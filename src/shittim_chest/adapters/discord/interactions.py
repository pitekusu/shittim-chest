"""Guild-scoped slash command and control-panel interaction runtime."""

from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import AsyncIterator, Mapping
from datetime import datetime

import discord
from discord import app_commands

from shittim_chest.adapters.discord.errors import DiscordAdapterError
from shittim_chest.adapters.discord.gateway import DiscordModeratorClient, InteractionHandler
from shittim_chest.adapters.discord_http import is_tv_publisher, tv_invite_view
from shittim_chest.application import (
    SHITTIM_COMMAND_NAME,
    AcceptDebateRequest,
    AcceptedDebate,
    BindDiscordContextCommand,
    CancelDebateCommand,
    DebateSnapshot,
    DiscordBotSlot,
    DiscordRuntimeConfig,
    PanelAction,
    PanelCustomId,
    RetryDebateCommand,
    nonce_from_uuid7,
)
from shittim_chest.application.discord_http import (
    TV_COMMAND_DESCRIPTION,
    TV_COMMAND_NAME,
    TV_DISABLED,
    TV_ENTRY_NAMES,
    TV_INVITATION,
    TV_JOIN_BUTTON,
    TV_UNAVAILABLE,
    TV_VOICE_GUIDE,
)
from shittim_chest.application.errors import ApplicationError, RuntimeNotReady
from shittim_chest.application.ports import (
    DebateInteractionUseCases,
    RepositoryBusy,
    RepositoryConflict,
    RepositoryQuotaExceeded,
)
from shittim_chest.domain import AttemptId, DebateId, DebatePhase

COMMAND_NAME = SHITTIM_COMMAND_NAME
COMMAND_DESCRIPTION = "3つの視点で質問を合議します"
QUESTION_DESCRIPTION = "合議したい質問"
HISTORY_LIMIT = 100
HTTP_ONLY_GATEWAY_MESSAGE = "このコマンドはHTTP受付専用です。時間をおいて再度お試しください。"


class _ModeratorCommandTree(app_commands.CommandTree[discord.Client]):
    def __init__(self, client: DiscordModeratorClient, launch: InteractionHandler) -> None:
        super().__init__(client)
        self._launch = launch

    async def interaction_check(self, interaction: discord.Interaction[discord.Client]) -> bool:
        # discord.py 2.7 treats non-slash commands as context menus. Handle Discord's
        # global type 4 here without adding it to the guild sync or dispatching twice.
        data = interaction.data
        if (
            interaction.type is discord.InteractionType.application_command
            and data
            and data.get("type") == 4
        ):
            if data.get("name") in TV_ENTRY_NAMES and not data.get("options"):
                await self._launch(interaction)
            return False
        return True


class DiscordInteractionController:
    """Own the Guild commands, component dispatch, and debate background tasks."""

    def __init__(
        self,
        *,
        clients: Mapping[DiscordBotSlot, discord.Client],
        config: DiscordRuntimeConfig,
        application: DebateInteractionUseCases,
    ) -> None:
        if set(clients) != set(DiscordBotSlot):
            raise ValueError("interaction controller requires every Discord Bot slot")
        self._clients = dict(clients)
        self._config = config
        self._application = application
        moderator = self._clients[DiscordBotSlot.MODERATOR]
        if not isinstance(moderator, DiscordModeratorClient):
            raise ValueError("interaction controller requires a dedicated moderator client")
        self._moderator = moderator
        self._guild = discord.Object(id=int(config.guild_id))
        self._tree = _ModeratorCommandTree(self._moderator, self._tv_callback)
        self._tasks: dict[DebateId, asyncio.Task[None]] = {}
        self._shutting_down = False
        self._register_command()
        self._moderator.set_interaction_handler(self._on_tv_join)

    @property
    def command_tree(self) -> app_commands.CommandTree[discord.Client]:
        """Expose the registered tree for deploy-time schema inspection only."""

        return self._tree

    @property
    def command_schema_hash(self) -> str:
        """Return a stable hash used to avoid unconditional command synchronization."""

        encoded = json.dumps(
            [
                _command_schema(),
                {"name": TV_COMMAND_NAME, "type": 1, "description": TV_COMMAND_DESCRIPTION},
            ],
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("utf-8")
        return hashlib.sha256(encoded).hexdigest()

    async def sync_command_if_changed(self, *, previous_schema_hash: str | None) -> bool:
        """Explicitly sync the Guild command only when a deploy-provided hash differs."""

        if previous_schema_hash == self.command_schema_hash:
            return False
        await self._tree.sync(guild=self._guild)
        return True

    def begin_shutdown(self) -> None:
        """Reject new interaction work before asynchronous shutdown begins."""

        self._shutting_down = True
        self._moderator.clear_interaction_handler()

    async def checkpoint_active(self) -> None:
        """Cancel active debates and await their application checkpoints."""

        tasks = tuple(self._tasks.values())
        for task in tasks:
            task.cancel()
        results = await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        for result in results:
            if isinstance(result, BaseException) and not isinstance(result, asyncio.CancelledError):
                raise RuntimeError("a debate task failed during checkpoint") from result

    async def close(self) -> None:
        """Stop interaction dispatch and checkpoint every owned debate task."""

        self.begin_shutdown()
        await self.checkpoint_active()

    def _register_command(self) -> None:
        command: app_commands.Command[app_commands.Group, ..., None] = app_commands.Command(
            name=COMMAND_NAME,
            description=COMMAND_DESCRIPTION,
            callback=self._http_only_callback,
        )
        self._tree.add_command(command, guild=self._guild)
        self._tree.add_command(
            app_commands.Command(
                name=TV_COMMAND_NAME,
                description=TV_COMMAND_DESCRIPTION,
                callback=self._tv_callback,
            ),
            guild=self._guild,
        )

    async def _on_tv_join(self, interaction: discord.Interaction[discord.Client]) -> None:
        if _component_custom_id(interaction) == TV_JOIN_BUTTON:
            await self._tv_callback(interaction)

    async def _tv_callback(self, interaction: discord.Interaction[discord.Client]) -> None:
        """Discord delivers to exactly one transport. Production uses signed HTTP."""
        message = TV_VOICE_GUIDE
        channel = interaction.channel
        if (
            not self._shutting_down
            and str(interaction.application_id)
            == self._config.application_id_for(DiscordBotSlot.MODERATOR)
            and isinstance(channel, discord.TextChannel | discord.VoiceChannel)
            and self._config.allows_activity(
                guild_id=str(interaction.guild_id),
                channel_id=str(channel.id),
                channel_type=channel.type.value,
            )
            and isinstance(interaction.user, discord.Member)
            and (
                interaction.type is not discord.InteractionType.component
                or _valid_tv_join(interaction)
            )
        ):
            if (
                isinstance(channel, discord.TextChannel)
                and interaction.type is discord.InteractionType.application_command
                and interaction.data
                and interaction.data.get("type") == 1
                and interaction.client.application_flags.embedded
            ):
                view = tv_invite_view()
                # Skip discord.py's per-message view cache. The gateway routes every click.
                view.stop()
                await interaction.response.send_message(
                    TV_INVITATION, view=view, allowed_mentions=discord.AllowedMentions.none()
                )
                return
            try:
                async with asyncio.timeout(1.6):
                    state = await interaction.user.fetch_voice()
            except discord.NotFound:
                pass
            except discord.HTTPException, TimeoutError:
                message = TV_UNAVAILABLE
            else:
                if (
                    isinstance(state.channel, discord.VoiceChannel)
                    and state.channel.guild.id == interaction.guild_id
                    and (isinstance(channel, discord.TextChannel) or state.channel.id == channel.id)
                ):
                    if interaction.client.application_flags.embedded:
                        await interaction.response.launch_activity()
                        return
                    message = TV_DISABLED
        await interaction.response.send_message(
            message,
            ephemeral=True,
            allowed_mentions=discord.AllowedMentions.none(),
        )

    @app_commands.describe(
        question=QUESTION_DESCRIPTION, image1="参考画像1", image2="参考画像2", image3="参考画像3"
    )
    async def _http_only_callback(
        self,
        interaction: discord.Interaction[discord.Client],
        question: app_commands.Range[str, 1, 1000],
        image1: discord.Attachment | None = None,
        image2: discord.Attachment | None = None,
        image3: discord.Attachment | None = None,
    ) -> None:
        """Fail closed if Discord unexpectedly delivers the HTTP command via Gateway."""

        del question, image1, image2, image3
        await interaction.response.send_message(
            HTTP_ONLY_GATEWAY_MESSAGE,
            ephemeral=True,
            allowed_mentions=discord.AllowedMentions.none(),
        )

    @app_commands.describe(question=QUESTION_DESCRIPTION)
    async def _command_callback(
        self,
        interaction: discord.Interaction[discord.Client],
        question: app_commands.Range[str, 1, 1000],
    ) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)
        accepted: AcceptedDebate | None = None
        try:
            self._ensure_running()
            request, channel = self._accept_request(interaction, question)
            accepted = await self._application.accept_debate(request)
            snapshot = await self._application.get_debate(accepted.debate_id)
            if _has_bound_context(snapshot):
                await self._finish_accept(interaction, snapshot)
                self._ensure_running()
                self._start_debate(snapshot.state.debate_id)
                return
            bound = await self._provision_context(
                interaction=interaction,
                channel=channel,
                question=question,
                snapshot=snapshot,
            )
            await self._finish_accept(interaction, bound)
            self._ensure_running()
            self._start_debate(bound.state.debate_id)
        except asyncio.CancelledError:
            raise
        except Exception as error:
            if accepted is not None:
                await self._cancel_unbound(interaction, accepted)
            await self._respond_with_error(interaction, error)

    async def _on_interaction(self, interaction: discord.Interaction[discord.Client]) -> None:
        custom_id = _component_custom_id(interaction)
        if custom_id is None or not custom_id.startswith("shittim:v1:"):
            return
        await interaction.response.defer(ephemeral=True, thinking=True)
        try:
            self._ensure_running()
            panel_id = PanelCustomId.parse(custom_id)
            expected_attempt = panel_id.expected_attempt_id()
            snapshot, message = await self._panel_context(interaction, panel_id)
            can_manage_messages = interaction.permissions.manage_messages
            if panel_id.action is PanelAction.CANCEL:
                await self._handle_cancel(
                    interaction,
                    message,
                    snapshot,
                    expected_attempt,
                    can_manage_messages,
                    panel_id.operation_id,
                )
            else:
                await self._handle_retry(
                    interaction,
                    message,
                    snapshot,
                    expected_attempt,
                    can_manage_messages,
                    panel_id.operation_id,
                )
        except asyncio.CancelledError:
            raise
        except Exception as error:
            await self._respond_with_error(interaction, error)

    def _accept_request(
        self,
        interaction: discord.Interaction[discord.Client],
        question: str,
    ) -> tuple[AcceptDebateRequest, discord.TextChannel]:
        channel = interaction.channel
        if (
            interaction.guild_id is None
            or interaction.channel_id is None
            or interaction.user is None
            or not isinstance(channel, discord.TextChannel)
        ):
            raise ValueError("the command requires a Guild text channel")
        user = interaction.user
        username = user.name
        display_name = user.display_name
        if not isinstance(username, str) or not isinstance(display_name, str):
            raise ValueError("Discord user name fields must be strings")
        return (
            AcceptDebateRequest(
                question=question,
                requester_id=str(user.id),
                requester_username=username,
                requester_display_name=display_name,
                guild_id=str(interaction.guild_id),
                channel_id=str(interaction.channel_id),
                operation_id=str(interaction.id),
            ),
            channel,
        )

    async def _provision_context(
        self,
        *,
        interaction: discord.Interaction[discord.Client],
        channel: discord.TextChannel,
        question: str,
        snapshot: DebateSnapshot,
    ) -> DebateSnapshot:
        starter_content = _starter_content(question)
        starter = await self._find_message(
            channel,
            nonce=str(interaction.id),
            content=starter_content,
            after=interaction.created_at,
        )
        if starter is None:
            starter = await channel.send(
                starter_content,
                nonce=str(interaction.id),
                allowed_mentions=discord.AllowedMentions.none(),
            )
        thread = await self._resolve_or_create_thread(starter, snapshot)
        panel = await self._resolve_or_create_panel(thread, snapshot)
        await self._application.bind_discord_context(
            BindDiscordContextCommand(
                debate_id=snapshot.state.debate_id,
                starter_message_id=str(starter.id),
                thread_id=str(thread.id),
                control_panel_message_id=str(panel.id),
            )
        )
        return await self._application.get_debate(snapshot.state.debate_id)

    async def _resolve_or_create_thread(
        self,
        starter: discord.Message,
        snapshot: DebateSnapshot,
    ) -> discord.Thread:
        thread: discord.Thread | None
        if starter.thread is not None:
            thread = starter.thread
        else:
            cached = self._moderator.get_channel(starter.id)
            thread = cached if isinstance(cached, discord.Thread) else None
        if thread is None:
            try:
                fetched = await self._moderator.fetch_channel(starter.id)
            except discord.NotFound:
                fetched = None
            thread = fetched if isinstance(fetched, discord.Thread) else None
        if thread is None:
            thread = await starter.create_thread(
                name=f"Shittim {str(snapshot.state.debate_id)[:8]}",
                auto_archive_duration=1440,
            )
        if str(thread.guild.id) != snapshot.guild_id or thread.locked:
            raise ValueError("the created thread is unavailable")
        return thread

    async def _resolve_or_create_panel(
        self,
        thread: discord.Thread,
        snapshot: DebateSnapshot,
    ) -> discord.Message:
        content = _panel_content(snapshot)
        nonce = nonce_from_uuid7(snapshot.state.attempt_id.value)
        panel = await self._find_message(
            thread,
            nonce=nonce,
            content=content,
            after=snapshot.attempt_created_at,
        )
        if panel is not None:
            return panel
        return await thread.send(
            content,
            nonce=nonce,
            allowed_mentions=discord.AllowedMentions.none(),
            view=_panel_view(snapshot),
        )

    async def _find_message(
        self,
        channel: discord.TextChannel | discord.Thread,
        *,
        nonce: str,
        content: str,
        after: datetime,
    ) -> discord.Message | None:
        user = self._moderator.user
        if user is None:
            raise ValueError("moderator identity is not ready")
        history: AsyncIterator[discord.Message] = channel.history(
            limit=HISTORY_LIMIT,
            after=after,
            oldest_first=True,
        )
        async for message in history:
            if message.author.id != user.id or str(message.nonce) != nonce:
                continue
            if message.content != content:
                raise ValueError("Discord setup message conflicts with the expected content")
            return message
        return None

    async def _panel_context(
        self,
        interaction: discord.Interaction[discord.Client],
        panel_id: PanelCustomId,
    ) -> tuple[DebateSnapshot, discord.Message]:
        message = interaction.message
        if (
            interaction.application_id
            != int(self._config.application_id_for(DiscordBotSlot.MODERATOR))
            or interaction.guild_id is None
            or interaction.channel_id is None
            or message is None
        ):
            raise ValueError("panel interaction context is incomplete")
        snapshot = await self._application.get_debate(panel_id.debate_id)
        if (
            str(interaction.guild_id) != snapshot.guild_id
            or snapshot.thread_id != str(interaction.channel_id)
            or snapshot.control_panel_message_id != str(message.id)
        ):
            raise ValueError("panel interaction does not match the persisted context")
        return snapshot, message

    async def _handle_cancel(
        self,
        interaction: discord.Interaction[discord.Client],
        message: discord.Message,
        snapshot: DebateSnapshot,
        expected_attempt: AttemptId,
        can_manage_messages: bool,
        operation_id: str,
    ) -> None:
        result = await self._application.cancel_debate(
            CancelDebateCommand(
                debate_id=snapshot.state.debate_id,
                actor_id=str(interaction.user.id),
                operation_id=operation_id,
                can_manage_messages=can_manage_messages,
                expected_attempt_id=expected_attempt,
            )
        )
        await self._stop_debate(result.debate_id)
        self._ensure_running()
        self._start_debate(result.debate_id)
        await self._edit_response(interaction, "討論を中止しました。")

    async def _handle_retry(
        self,
        interaction: discord.Interaction[discord.Client],
        message: discord.Message,
        snapshot: DebateSnapshot,
        expected_attempt: AttemptId,
        can_manage_messages: bool,
        operation_id: str,
    ) -> None:
        result = await self._application.retry_debate(
            RetryDebateCommand(
                debate_id=snapshot.state.debate_id,
                actor_id=str(interaction.user.id),
                operation_id=operation_id,
                can_manage_messages=can_manage_messages,
                expected_attempt_id=expected_attempt,
            )
        )
        current = await self._application.get_debate(result.debate_id)
        if current.state.attempt_id != result.attempt_id:
            raise ValueError("retry operation is no longer the current attempt")
        await _edit_panel(message, current)
        self._ensure_running()
        self._start_debate(result.debate_id)
        await self._edit_response(interaction, "討論を再試行します。")

    async def _finish_accept(
        self,
        interaction: discord.Interaction[discord.Client],
        snapshot: DebateSnapshot,
    ) -> None:
        if snapshot.thread_id is None:
            raise ValueError("accepted debate is missing its thread")
        await self._edit_response(
            interaction,
            f"受付しました。討論スレッド: <#{snapshot.thread_id}>",
        )

    async def _cancel_unbound(
        self,
        interaction: discord.Interaction[discord.Client],
        accepted: AcceptedDebate,
    ) -> None:
        try:
            snapshot = await self._application.get_debate(accepted.debate_id)
            if _has_bound_context(snapshot) or snapshot.state.phase.is_terminal:
                return
            await self._application.cancel_debate(
                CancelDebateCommand(
                    debate_id=accepted.debate_id,
                    actor_id=str(interaction.user.id),
                    operation_id=f"{interaction.id}f",
                    expected_attempt_id=accepted.attempt_id,
                )
            )
        except Exception:
            return

    def _start_debate(self, debate_id: DebateId) -> None:
        current = self._tasks.get(debate_id)
        if current is not None and not current.done():
            return
        task = asyncio.create_task(
            self._run_and_refresh(debate_id),
            name=f"debate:{debate_id}",
        )
        self._tasks[debate_id] = task
        task.add_done_callback(lambda completed: self._task_done(debate_id, completed))

    async def _run_and_refresh(self, debate_id: DebateId) -> None:
        await self._application.run_debate(debate_id)
        await self._refresh_panel(debate_id)

    async def _refresh_panel(self, debate_id: DebateId) -> None:
        snapshot = await self._application.get_debate(debate_id)
        if snapshot.thread_id is None or snapshot.control_panel_message_id is None:
            return
        channel = self._moderator.get_channel(int(snapshot.thread_id))
        if channel is None:
            channel = await self._moderator.fetch_channel(int(snapshot.thread_id))
        if not isinstance(channel, discord.Thread):
            raise ValueError("persisted panel thread is unavailable")
        message = await channel.fetch_message(int(snapshot.control_panel_message_id))
        await _edit_panel(message, snapshot)

    async def _stop_debate(self, debate_id: DebateId) -> None:
        task = self._tasks.get(debate_id)
        if task is None or task.done():
            return
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    def _task_done(self, debate_id: DebateId, task: asyncio.Task[None]) -> None:
        if self._tasks.get(debate_id) is task:
            self._tasks.pop(debate_id, None)
        if not task.cancelled():
            task.exception()

    def _ensure_running(self) -> None:
        if self._shutting_down:
            raise RuntimeNotReady("the Discord runtime is shutting down")

    async def _respond_with_error(
        self,
        interaction: discord.Interaction[discord.Client],
        error: Exception,
    ) -> None:
        await self._edit_response(interaction, _safe_error_message(error))

    @staticmethod
    async def _edit_response(
        interaction: discord.Interaction[discord.Client],
        content: str,
    ) -> None:
        await interaction.edit_original_response(
            content=content,
            allowed_mentions=discord.AllowedMentions.none(),
        )


def _command_schema() -> dict[str, object]:
    return {
        "name": COMMAND_NAME,
        "description": COMMAND_DESCRIPTION,
        "type": 1,
        "options": [
            {
                "name": "question",
                "description": QUESTION_DESCRIPTION,
                "type": 3,
                "required": True,
                "min_length": 1,
                "max_length": 1000,
            },
            *[
                {
                    "name": f"image{index}",
                    "description": f"参考画像{index}",
                    "type": 11,
                    "required": False,
                }
                for index in range(1, 4)
            ],
        ],
    }


def _component_custom_id(interaction: discord.Interaction[discord.Client]) -> str | None:
    if interaction.type is not discord.InteractionType.component or interaction.data is None:
        return None
    value = interaction.data.get("custom_id")
    return value if isinstance(value, str) else None


def _valid_tv_join(interaction: discord.Interaction[discord.Client]) -> bool:
    message = interaction.message
    return (
        isinstance(interaction.channel, discord.TextChannel)
        and interaction.data is not None
        and interaction.data.get("component_type") == discord.ComponentType.button.value
        and message is not None
        and message.channel.id == interaction.channel.id
        and (message.guild is None or message.guild.id == interaction.guild_id)
        and not message.flags.ephemeral
        and message.author.bot
        and is_tv_publisher(
            str(interaction.application_id),
            author=str(message.author.id),
            application=str(message.application_id) if message.application_id is not None else None,
            webhook=str(message.webhook_id) if message.webhook_id is not None else None,
        )
        and (
            message.interaction_metadata is None
            or message.interaction_metadata.type is discord.InteractionType.application_command
        )
        and sum(
            isinstance(button, discord.Button)
            and button.custom_id == TV_JOIN_BUTTON
            and not button.disabled
            for row in message.components
            if isinstance(row, discord.ActionRow)
            for button in row.children
        )
        == 1
    )


def _has_bound_context(snapshot: DebateSnapshot) -> bool:
    values = (
        snapshot.starter_message_id,
        snapshot.thread_id,
        snapshot.control_panel_message_id,
    )
    if all(value is None for value in values):
        return False
    if any(value is None for value in values):
        raise ValueError("persisted Discord context is partially bound")
    return True


def _starter_content(question: str) -> str:
    return f"**質問**\n{question}\n\n3つの視点で合議を開始します。"


def _panel_content(snapshot: DebateSnapshot) -> str:
    progress = {
        DebatePhase.FORMING_PREFERENCES: "それぞれの考えを整理中",
        DebatePhase.SELECTING_CANDIDATES: "提案を選択中",
    }.get(snapshot.state.phase, snapshot.state.phase.value)
    lines = [
        "**操作パネル**",
        f"状態: `{progress}`",
        f"試行: `{snapshot.state.attempt_id}`",
    ]
    parent_thread = snapshot.follow_up_parent_thread_id
    if parent_thread is not None and all(
        value.isascii() and value.isdecimal() for value in (snapshot.guild_id, parent_thread)
    ):
        lines.append(
            f"前の討論: <https://discord.com/channels/{snapshot.guild_id}/{parent_thread}>"
        )
    return "\n".join(lines)


def _panel_view(snapshot: DebateSnapshot) -> discord.ui.View:
    view = discord.ui.View(timeout=None)
    cancel_id = PanelCustomId.for_attempt(
        debate_id=snapshot.state.debate_id,
        attempt_id=snapshot.state.attempt_id,
        action=PanelAction.CANCEL,
    ).encode()
    retry_id = PanelCustomId.for_attempt(
        debate_id=snapshot.state.debate_id,
        attempt_id=snapshot.state.attempt_id,
        action=PanelAction.RETRY,
    ).encode()
    view.add_item(
        discord.ui.Button(
            label="中止",
            style=discord.ButtonStyle.danger,
            custom_id=cancel_id,
            disabled=snapshot.state.phase.is_terminal,
        )
    )
    view.add_item(
        discord.ui.Button(
            label="再試行",
            style=discord.ButtonStyle.primary,
            custom_id=retry_id,
            disabled=snapshot.state.phase is not DebatePhase.FAILED,
        )
    )
    return view


async def _edit_panel(message: discord.Message, snapshot: DebateSnapshot) -> None:
    await message.edit(
        content=_panel_content(snapshot),
        allowed_mentions=discord.AllowedMentions.none(),
        view=_panel_view(snapshot),
    )


def _safe_error_message(error: Exception) -> str:
    if isinstance(error, RepositoryBusy):
        return "現在3件の討論を処理中です。完了後にもう一度お試しください。"
    if isinstance(error, RepositoryQuotaExceeded):
        return "本日の受付上限に達しました。"
    if isinstance(error, RepositoryConflict):
        return "状態が更新されました。最新の操作パネルでもう一度お試しください。"
    if isinstance(error, DiscordAdapterError):
        return "Discordへの反映に失敗しました。しばらくしてからお試しください。"
    if isinstance(error, ApplicationError):
        return f"操作を受け付けられませんでした ({error.code})。"
    if isinstance(error, discord.Forbidden):
        return "Discordの必要な権限がありません。管理者へ確認してください。"
    if isinstance(error, discord.HTTPException | OSError):
        return "Discordとの通信に失敗しました。しばらくしてからお試しください。"
    return "操作を完了できませんでした。"
