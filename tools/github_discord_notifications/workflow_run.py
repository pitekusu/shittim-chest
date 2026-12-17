# SPDX-License-Identifier: MIT
"""Workflow-run notification rendering and orchestration."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from typing import Protocol

from tools.github_discord_notifications.formatting import (
    GREEN,
    RED,
    DiscordEmbed,
    DiscordField,
    conclusion_presentation,
    join_lines,
    message_payload,
)
from tools.github_discord_notifications.github_api import GitHubApiError, object_value, string_value
from tools.github_discord_notifications.models import JsonObject, JsonValue


@dataclass(frozen=True, slots=True)
class WorkflowTarget:
    """Trusted workflow identity and Discord destination."""

    path: str
    thread_environment: str
    logical_thread: str
    notify_success: bool = True


_ROSTER_UPDATE = WorkflowTarget(
    ".github/workflows/student-gacha-roster-update.yml",
    "DISCORD_THREAD_CI",
    "CI・定期実行",
    notify_success=False,
)
_ROSTER_FAILURES = {
    "failure": "失敗",
    "cancelled": "キャンセル",
    "timed_out": "タイムアウト",
    "action_required": "対応が必要",
    "startup_failure": "起動失敗",
    "stale": "期限切れ",
}

WORKFLOW_TARGETS = {
    "Student Gacha Roster Update": _ROSTER_UPDATE,
    "CI": WorkflowTarget(".github/workflows/ci.yml", "DISCORD_THREAD_CI", "CI・定期実行"),
    "Dependency Graph": WorkflowTarget(
        ".github/workflows/dependency-graph.yml",
        "DISCORD_THREAD_SECURITY",
        "セキュリティ",
    ),
    "Release Tool Versions": WorkflowTarget(
        ".github/workflows/tool-versions.yml",
        "DISCORD_THREAD_SECURITY",
        "セキュリティ",
    ),
    "Discord Repository Events": WorkflowTarget(
        ".github/workflows/discord-repository-events.yml",
        "DISCORD_THREAD_SECURITY",
        "セキュリティ",
        notify_success=False,
    ),
    "Discord Security Digest": WorkflowTarget(
        ".github/workflows/discord-security-digest.yml",
        "DISCORD_THREAD_SECURITY",
        "セキュリティ",
        notify_success=False,
    ),
    "Production Deploy Guard": WorkflowTarget(
        ".github/workflows/production-deploy-guard.yml",
        "DISCORD_THREAD_SECURITY",
        "セキュリティ",
    ),
    "Production Release": WorkflowTarget(
        ".github/workflows/release.yml",
        "DISCORD_THREAD_SECURITY",
        "セキュリティ",
    ),
    "Infrastructure Drift": WorkflowTarget(
        ".github/workflows/drift.yml",
        "DISCORD_THREAD_SECURITY",
        "セキュリティ",
    ),
}


class GitHubReader(Protocol):
    """The read-only GitHub API operations used by this command."""

    def get_object(self, path: str, *, query: dict[str, str] | None = None) -> JsonObject: ...

    def get_array(self, path: str, *, query: dict[str, str] | None = None) -> list[JsonValue]: ...


class DiscordSender(Protocol):
    """The bounded Discord transport used by this command."""

    def send(self, *, webhook_url: str, thread_id: str, payload: JsonObject) -> None: ...


@dataclass(frozen=True, slots=True)
class NotificationResult:
    """Content-free execution result for the GitHub Step Summary."""

    kind: str
    logical_thread: str
    target_url: str


@dataclass(frozen=True, slots=True)
class PullRequestMetadata:
    """Bounded PR metadata resolved from trusted GitHub REST responses."""

    number: str | None
    title: str


def resolve_workflow_target(run: JsonObject) -> WorkflowTarget | None:
    """Allow only the exact repository workflow name/path pair."""

    name = string_value(run.get("name"))
    target = WORKFLOW_TARGETS.get(name)
    if target is None or string_value(run.get("path")) != target.path:
        return None
    return target


def run_notification(
    *,
    event: JsonObject,
    environment: Mapping[str, str],
    github: GitHubReader,
    discord: DiscordSender,
) -> tuple[NotificationResult, ...]:
    """Render and send a trusted workflow completion and optional Dependabot merge."""

    run = object_value(event.get("workflow_run"), label="workflow_run")
    target = resolve_workflow_target(run)
    if target is None:
        return ()

    conclusion = string_value(run.get("conclusion"), default="unknown")
    if conclusion == "success" and not target.notify_success:
        return ()

    if target is _ROSTER_UPDATE:
        if (
            _repository_name(event, run) != "pitekusu/shittim-chest"
            or run.get("head_branch") != "main"
            or run.get("event") not in ("schedule", "workflow_dispatch")
            or conclusion not in _ROSTER_FAILURES
        ):
            return ()
        embed = _roster_failure_embed(github, run, conclusion)
        discord.send(
            webhook_url=_required(environment, "DISCORD_WEBHOOK_URL"),
            thread_id=_required(environment, target.thread_environment),
            payload=message_payload(
                embed, alert_user_id=environment.get("ROSTER_ALERT_USER_ID", "").strip() or None
            ),
        )
        return (NotificationResult("workflow-run", target.logical_thread, embed.url),)

    webhook_url = _required(environment, "DISCORD_WEBHOOK_URL")
    thread_id = _required(environment, target.thread_environment)
    role_id = environment.get("DISCORD_ALERT_ROLE_ID", "").strip() or None
    presentation = conclusion_presentation(conclusion)
    failed_jobs = _failed_job_names(github, run) if conclusion != "success" else ()
    repository = _repository_name(event, run)
    pull_request = _pull_request_for_run(github, run)
    embed = workflow_embed(
        run,
        failed_jobs=failed_jobs,
        repository=repository,
        pull_request=pull_request,
    )
    discord.send(
        webhook_url=webhook_url,
        thread_id=thread_id,
        payload=message_payload(
            embed,
            alert_role_id=role_id if presentation.mention_role else None,
        ),
    )
    results = [
        NotificationResult(
            kind="workflow-run",
            logical_thread=target.logical_thread,
            target_url=string_value(run.get("html_url")),
        )
    ]

    dependabot_pull = _merged_dependabot_pull(github, run)
    if dependabot_pull is not None:
        dependabot_thread = _required(environment, "DISCORD_THREAD_DEPENDABOT")
        discord.send(
            webhook_url=webhook_url,
            thread_id=dependabot_thread,
            payload=message_payload(dependabot_merge_embed(dependabot_pull, run)),
        )
        results.append(
            NotificationResult(
                kind="dependabot-merge",
                logical_thread="Dependabot",
                target_url=string_value(dependabot_pull.get("html_url")),
            )
        )
    return tuple(results)


def workflow_embed(
    run: JsonObject,
    *,
    failed_jobs: tuple[str, ...],
    repository: str = "unknown/unknown",
    pull_request: PullRequestMetadata | None = None,
) -> DiscordEmbed:
    """Build one bounded workflow completion embed."""

    conclusion = string_value(run.get("conclusion"), default="unknown")
    presentation = conclusion_presentation(conclusion)
    actor = object_value(run.get("actor"), label="workflow_run.actor")
    started = string_value(run.get("run_started_at"), default=string_value(run.get("created_at")))
    completed = string_value(run.get("updated_at"))
    duration = _duration(started, completed)
    run_number = string_value(run.get("run_number"))
    run_attempt = string_value(run.get("run_attempt"), default="1")
    fields = [
        DiscordField("結果", f"{presentation.icon} {conclusion}", True),
        DiscordField("イベント", string_value(run.get("event")), True),
        DiscordField("Repository", repository, True),
        DiscordField("ブランチ", string_value(run.get("head_branch")), True),
        DiscordField("Commit", string_value(run.get("head_sha"))[:7], True),
        DiscordField("実行者", string_value(actor.get("login")), True),
        DiscordField("実行", f"#{run_number} / attempt {run_attempt}", True),
        DiscordField("開始日時", _jst_timestamp(started), True),
        DiscordField("実行時間", duration, True),
    ]
    if pull_request is not None:
        number = f"#{pull_request.number}" if pull_request.number is not None else "unavailable"
        fields.extend(
            (
                DiscordField("Pull Request", number, True),
                DiscordField("PR title", pull_request.title),
            )
        )
    if failed_jobs:
        fields.append(DiscordField("失敗・中断ジョブ", join_lines(failed_jobs)))
    fields.append(DiscordField("必要な処置", presentation.action))
    workflow_name = string_value(run.get("name"))
    return DiscordEmbed(
        title=f"{presentation.icon} {workflow_name}: {conclusion}",
        description="GitHub Actionsの実行が完了しました。",
        color=presentation.color,
        url=string_value(run.get("html_url")),
        fields=tuple(fields),
        timestamp=completed,
    )


def dependabot_merge_embed(pull: JsonObject, run: JsonObject) -> DiscordEmbed:
    """Build a trusted notification for a Dependabot PR merged into main."""

    number = string_value(pull.get("number"))
    title = string_value(pull.get("title"))
    merged_at = string_value(pull.get("merged_at"), default=string_value(run.get("updated_at")))
    return DiscordEmbed(
        title=f"✅ Dependabot PR #{number} merged",
        description=title,
        color=GREEN,
        url=string_value(pull.get("html_url")),
        fields=(
            DiscordField("base", _nested_name(pull, "base"), True),
            DiscordField("head", _nested_name(pull, "head"), True),
            DiscordField("必要な処置", "mainのCI結果を確認してください。"),
        ),
        timestamp=merged_at,
    )


def _jst_timestamp(value: str) -> str:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return value
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    jst = timezone(timedelta(hours=9), name="JST")
    return parsed.astimezone(jst).strftime("%Y-%m-%d %H:%M:%S JST")


def _workflow_jobs(github: GitHubReader, run: JsonObject) -> list[JsonValue]:
    run_id = string_value(run.get("id"), default="")
    attempt = string_value(run.get("run_attempt"), default="1")
    if not run_id.isdecimal() or not attempt.isdecimal():
        raise GitHubApiError("workflow_run id and attempt must be decimal integers")
    response = github.get_object(
        f"actions/runs/{run_id}/attempts/{attempt}/jobs",
        query={"per_page": "100"},
    )
    jobs = response.get("jobs")
    if not isinstance(jobs, list):
        raise GitHubApiError("GitHub workflow jobs response did not contain an array")
    return jobs


def _roster_failure_stage(github: GitHubReader, run: JsonObject) -> str:
    """Use job metadata only to select fixed text, never post logs or arbitrary step names."""
    unknown = "停止した処理を特定できませんでした。"
    try:
        jobs = _workflow_jobs(github, run)
    except (GitHubApiError, OSError) as _error:
        return unknown
    for job in jobs:
        if not isinstance(job, dict) or string_value(job.get("conclusion")) not in _ROSTER_FAILURES:
            continue
        if job.get("name") == "calendar":
            return "照合日の判定"
        if job.get("name") in ("dispatch", "dispatch / publish"):
            return "mainの検査・名簿の配信・結果通知"
        if job.get("name") != "update":
            continue
        steps = job.get("steps")
        if isinstance(steps, list):
            for step in steps:
                if not isinstance(step, dict):
                    continue
                if string_value(step.get("conclusion")) not in _ROSTER_FAILURES:
                    continue
                if step.get("name") == "Compare the Wiki with the protected data branch":
                    return "Wikiと名簿の照合"
                if step.get("name") in (
                    "Create a short-lived token for this repository",
                    "Commit the verified JSON to the roster branch",
                ):
                    return "専用ブランチの名簿更新"
        return "名簿の照合・保存"
    return unknown


def _roster_failure_embed(github: GitHubReader, run: JsonObject, conclusion: str) -> DiscordEmbed:
    run_id = string_value(run.get("id"), default="")
    actions = "https://github.com/pitekusu/shittim-chest/actions"
    url = (
        f"{actions}/runs/{run_id}"
        if run_id.isascii() and run_id.isdecimal()
        else f"{actions}/workflows/student-gacha-roster-update.yml"
    )
    return DiscordEmbed(
        title=f"生徒募集の名簿更新　{_ROSTER_FAILURES[conclusion]}",
        description="タイトルからGitHub Actionsを開き、実行結果を確認してください。",
        color=RED,
        url=url,
        fields=(
            DiscordField("停止した処理", _roster_failure_stage(github, run)),
            DiscordField("実行方法", "定期実行" if run.get("event") == "schedule" else "手動実行"),
        ),
        timestamp=utc_now(),
    )


def _failed_job_names(github: GitHubReader, run: JsonObject) -> tuple[str, ...]:
    failed: list[str] = []
    for item in _workflow_jobs(github, run):
        if not isinstance(item, dict):
            continue
        job = item
        if string_value(job.get("conclusion"), default="") in {
            "failure",
            "cancelled",
            "timed_out",
            "action_required",
        }:
            failed.append(string_value(job.get("name")))
        if len(failed) == 8:
            break
    return tuple(failed)


def _merged_dependabot_pull(github: GitHubReader, run: JsonObject) -> JsonObject | None:
    if not (
        string_value(run.get("name")) == "CI"
        and string_value(run.get("event")) == "push"
        and string_value(run.get("head_branch")) == "main"
    ):
        return None
    sha = string_value(run.get("head_sha"), default="")
    if not sha:
        raise GitHubApiError("CI push workflow did not provide head_sha")
    pulls = github.get_array(f"commits/{sha}/pulls")
    for item in pulls:
        if not isinstance(item, dict):
            continue
        pull = item
        user = pull.get("user")
        if (
            isinstance(user, dict)
            and string_value(user.get("login")) == "dependabot[bot]"
            and pull.get("merged_at") is not None
        ):
            return pull
    return None


def _repository_name(event: JsonObject, run: JsonObject) -> str:
    for container in (event.get("repository"), run.get("repository")):
        if not isinstance(container, dict):
            continue
        full_name = string_value(container.get("full_name"), default="").strip()
        if full_name:
            return full_name
    return "repository metadata unavailable"


def _pull_request_for_run(
    github: GitHubReader,
    run: JsonObject,
) -> PullRequestMetadata | None:
    event_name = string_value(run.get("event"), default="")
    if event_name not in {"pull_request", "pull_request_target"}:
        return None
    candidates = _pull_request_numbers(run.get("pull_requests"))
    if len(candidates) > 1:
        return _unavailable_pull_request()
    try:
        if len(candidates) == 1:
            return _pull_request_details(github, candidates[0])
        sha = string_value(run.get("head_sha"), default="")
        if not sha:
            return _unavailable_pull_request()
        related = github.get_array(f"commits/{sha}/pulls")
        fallback_candidates = _pull_request_numbers(related)
        if len(fallback_candidates) != 1:
            return _unavailable_pull_request()
        return _pull_request_details(github, fallback_candidates[0])
    except GitHubApiError:
        return _unavailable_pull_request()


def _pull_request_numbers(value: JsonValue | None) -> tuple[str, ...]:
    if not isinstance(value, list):
        return ()
    numbers: list[str] = []
    for item in value:
        if not isinstance(item, dict):
            continue
        number = string_value(item.get("number"), default="")
        if number.isdecimal() and number not in numbers:
            numbers.append(number)
    return tuple(numbers)


def _pull_request_details(github: GitHubReader, number: str) -> PullRequestMetadata:
    pull_request = github.get_object(f"pulls/{number}")
    if string_value(pull_request.get("number"), default="") != number:
        raise GitHubApiError("GitHub pull request response did not match the workflow run")
    title = string_value(pull_request.get("title"), default="").strip()
    if not title:
        raise GitHubApiError("GitHub pull request response did not contain a title")
    return PullRequestMetadata(number=number, title=title)


def _unavailable_pull_request() -> PullRequestMetadata:
    return PullRequestMetadata(number=None, title="PR metadata unavailable")


def _duration(start: str, end: str) -> str:
    try:
        started = datetime.fromisoformat(start.replace("Z", "+00:00"))
        completed = datetime.fromisoformat(end.replace("Z", "+00:00"))
        seconds = max(0, int((completed - started).total_seconds()))
    except ValueError:
        return "不明"
    minutes, seconds = divmod(seconds, 60)
    hours, minutes = divmod(minutes, 60)
    if hours:
        return f"{hours}h {minutes}m {seconds}s"
    if minutes:
        return f"{minutes}m {seconds}s"
    return f"{seconds}s"


def _nested_name(pull: JsonObject, key: str) -> str:
    value = pull.get(key)
    if not isinstance(value, dict):
        return "—"
    return string_value(value.get("ref"))


def _required(environment: Mapping[str, str], name: str) -> str:
    value = environment.get(name, "").strip()
    if not value:
        raise ValueError(f"required environment variable {name} is not configured")
    return value


def utc_now() -> str:
    """Return a Discord-compatible UTC timestamp for failure summaries."""

    return datetime.now(UTC).isoformat().replace("+00:00", "Z")
