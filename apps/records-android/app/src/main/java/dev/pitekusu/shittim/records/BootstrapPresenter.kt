package dev.pitekusu.shittim.records

import android.content.ActivityNotFoundException
import android.content.Context
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.rememberNavBackStack
import coil3.SingletonImageLoader
import com.slack.circuit.runtime.CircuitUiEvent
import com.slack.circuit.runtime.CircuitUiState
import com.slack.circuit.runtime.presenter.Presenter
import com.slack.circuit.runtime.screen.Screen
import dev.pitekusu.shittim.records.auth.MobileLoginContract
import dev.pitekusu.shittim.records.auth.MobileLoginStatus
import dev.pitekusu.shittim.records.auth.MobileLoginStep
import dev.pitekusu.shittim.records.auth.MobileSessionModel
import dev.pitekusu.shittim.records.auth.SessionState
import dev.zacsweers.metro.Inject
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.withTimeoutOrNull

internal enum class ThemeChoice {
  System,
  Light,
  Dark,
}

// Circuit owns presentation; Nav3 owns list/detail routes inside this fixed root screen.
internal data object BootstrapScreen : Screen {
  class State(
    val themeChoice: ThemeChoice,
    val session: SessionState = SessionState.SignedOut(),
    val records: RecordListState = RecordListState.Idle,
    val record: RecordPreviewState = RecordPreviewState.Idle,
    val selectedRecordId: String? = null,
    val sync: RecordSyncState = RecordSyncState.Idle,
    val canReadRecords: Boolean = session is SessionState.SignedIn,
    val listQuery: RecordListQuery = RecordListQuery(),
    val requesters: List<RecordRequesterChoice> = emptyList(),
    val searching: Boolean = false,
    val loginCompletion: Int = 0,
    // The presenter supplies its real stack; this default is for static previews only.
    val backStack: List<NavKey> =
      listOf(RecordsList) + listOfNotNull(selectedRecordId?.let(::RecordDetail)),
    val recordOwner: String? = (session as? SessionState.SignedIn)?.cacheAccountId,
    val debate: DebateSubmissionState = DebateSubmissionState(),
    val debateStatus: DebateStatusState = DebateStatusState(),
    val debateHistory: DebateHistoryState = DebateHistoryState(),
    val debateOnline: Boolean = session is SessionState.SignedIn,
    val debateImages: List<RecordImagePresentation> = emptyList(),
    val demoEntryId: String? = null,
    val publicPageError: Boolean = false,
    val insights: InsightsUiState = InsightsUiState(),
    val momotalk: MomotalkUiState = MomotalkUiState(),
    val loadMomotalkAnimation: suspend (String, String, String) -> ByteArray? = { _, _, _ -> null },
    val studentGallery: StudentGallery? = null,
    val related: RecordRelatedState = RecordRelatedState(),
    val showFollowUpsFor: String? = null,
    val followUpDraftConflict: String? = null,
    val newDebateDraftConflict: Boolean = false,
    val followUpParent: RecordPreview? = null,
    val eventSink: (Event) -> Unit,
  ) : CircuitUiState

  sealed interface Event : CircuitUiEvent {
    data class SelectTheme(val choice: ThemeChoice) : Event

    data object EnterDemo : Event

    data object ExitDemo : Event

    data object ResetDemo : Event

    data class OpenPublicPage(val page: RecordsPublicPage) : Event

    data class OpenWebPage(val page: RecordsWebPage) : Event

    data object Login : Event

    data object Logout : Event

    data object Retry : Event

    data object RetryRecord : Event

    data object RetryRecordImages : Event

    data object RefreshRecords : Event

    data object RecordsAuthRequired : Event

    data class OpenRecord(val recordId: String) : Event

    data class OpenRelatedRecord(
      val sourceId: String,
      val targetId: String,
      val fromList: Boolean = false,
    ) : Event

    data class OpenRecordFollowUps(val recordId: String) : Event

    data class LoadRecordFollowUps(val recordId: String, val more: Boolean = false) : Event

    data class ComposeFollowUp(val recordId: String, val replaceDraft: Boolean = false) : Event

    data object DismissFollowUpDraftConflict : Event

    data object CloseRecord : Event

    data class SearchRecords(val text: String) : Event

    data class SelectWinner(val winner: RecordWinner) : Event

    data class SelectRequester(val displayName: String?) : Event

    data class SelectOrder(val order: RecordOrder) : Event

    data object ClearRecordQuery : Event

    data object ComposeDebate : Event

    data object DismissNewDebateDraftConflict : Event

    data object ConfirmNewDebateDraft : Event

    class EditDebate(val question: String) : Event {
      override fun toString(): String = "EditDebate(<redacted>)"
    }

    class AddDebateImages(val uris: List<Uri>) : Event {
      override fun toString() = "AddDebateImages(<redacted>)"
    }

    class RemoveDebateImage(val attachmentId: String) : Event

    data object DiscardMissingDebate : Event

    data class EditUnavailableFollowUp(val requestId: String) : Event

    data object SubmitDebate : Event

    data object CheckDebate : Event

    data object RetryDebate : Event

    data class ControlDebate(val requestId: String, val action: String) : Event

    data class CheckDebateControl(val requestId: String) : Event

    data class ResendDebateControl(val requestId: String) : Event

    data object ReauthenticateDebate : Event

    data object NewDebateDraft : Event

    data object ShowInsights : Event

    data class InsightsAction(val action: InsightsEvent) : Event

    data object ShowRecordsAbout : Event

    data object ShowStudentCollection : Event

    data object ShowMomotalk : Event

    data class MomotalkAction(val action: MomotalkEvent) : Event

    data class OpenDebateRequest(val requestId: String) : Event

    data object LoadMoreDebateRequests : Event

    data object RefreshDebateRequests : Event

    data class OpenDebateResult(val recordId: String) : Event
  }
}

private class StartupSeedDenial {
  var accountId: String? = null
}

internal class BootstrapPresenter
private constructor(
  private val runtime: RecordsRuntime,
  private val openRecords: (Context, (String) -> Boolean) -> RecordsRepository,
) : Presenter<BootstrapScreen.State> {
  @Inject
  constructor(
    runtime: RecordsRuntime,
  ) : this(
    runtime,
    { context, isActive ->
      RecordsRepository.open(context, isActive)
    },
  )

  constructor(session: MobileSessionModel) : this(RecordsRuntime(session = session))

  constructor(
    session: MobileSessionModel,
    openRecords: (Context, (String) -> Boolean) -> RecordsRepository,
  ) : this(RecordsRuntime(session = session), openRecords)

  @Composable
  override fun present(): BootstrapScreen.State {
    // Restore the presentation state, without persisting a device/account preference.
    var themeChoice by rememberSaveable { mutableStateOf(ThemeChoice.System) }
    var publicPageError by remember { mutableStateOf(false) }
    val session = runtime.session
    val demo = runtime.demo
    val demoSessionPlaceholder = remember { SessionState.SignedOut() }
    val sessionState = session?.state?.collectAsState()?.value ?: demoSessionPlaceholder
    val loginCompletion = session?.loginCompletion?.collectAsState()?.value ?: 0
    val cachePermit = session?.cachePermit?.collectAsState()?.value
    val pendingDestination = session?.pendingDestination?.collectAsState()?.value
    val demoDestination by runtime.demoDestination.collectAsState()
    val pendingImageShare by runtime.pendingImageShare.collectAsState()
    val cacheAccountId =
      if (demo != null && runtime.isActive(DEMO_ACCOUNT_ID)) DEMO_ACCOUNT_ID
      else cachePermit?.accountId?.takeIf(runtime::isActive)
    val backStack = rememberNavBackStack(RecordsList)
    // Only opaque routes are saveable. Account ownership stays in memory and a restored route
    // is just a hint: neither cache reads nor UI visibility can bypass the live permit.
    var stackOwner by remember { mutableStateOf<String?>(null) }
    if (sessionState == SessionState.SigningOut) {
      pendingImageShare?.let(runtime::discardDebateImageShare)
      backStack.closeRecord()
      stackOwner = null
    } else if (cacheAccountId != null && stackOwner != cacheAccountId) {
      if (stackOwner != null) {
        backStack.closeRecord()
        if (pendingDestination?.returnTo != STUDENT_GALLERY_PATH) {
          session?.discardDestination()
        }
      }
      if (demo != null) backStack.remove(RecordsAbout)
      stackOwner = cacheAccountId
    }
    LaunchedEffect(demoDestination, cacheAccountId) {
      val id = demoDestination ?: return@LaunchedEffect
      if (demo != null && runtime.consumeDemoRecord(id)) backStack.openRecord(id)
    }
    val selectedRoute = backStack.lastOrNull { it is RecordDetail } as? RecordDetail
    val selectedRecordId = selectedRoute?.recordId.takeIf { cacheAccountId != null }
    val context = LocalContext.current
    val signedIn = sessionState is SessionState.SignedIn
    val connection = rememberRecordsConnection()
    val networkAvailable = connection != RecordsConnection.Offline
    val debateOnline = (demo != null && cacheAccountId != null) || (signedIn && networkAvailable)
    RecordNotificationPermissionEffect(
      authorized = cacheAccountId != null && (signedIn || demo != null),
      demoEntryId = runtime.demoEntryId,
    )
    val currentSignedIn by rememberUpdatedState(signedIn)
    val currentNetworkAvailable by rememberUpdatedState(networkAvailable)
    val currentSessionState by rememberUpdatedState(sessionState)
    DisposableEffect(cacheAccountId) {
      // Restored offline access can show decoded avatars before SignedIn exists.
      onDispose {
        if (cacheAccountId != null) SingletonImageLoader.get(context).memoryCache?.clear()
      }
    }
    val launcher =
      rememberLauncherForActivityResult(MobileLoginContract()) { session?.loginResult(it) }
    val modelOwner = requireNotNull(LocalViewModelStoreOwner.current)
    var insightsSelection by remember(cacheAccountId) { mutableStateOf(InsightsSelection()) }
    val insightsModel =
      remember(cacheAccountId, cachePermit, modelOwner) {
        cacheAccountId?.let { owner ->
          val factory = viewModelFactory {
            initializer {
              createInsightsModel(
                context.applicationContext,
                runtime,
                owner,
                cachePermit,
                insightsSelection,
              )
            }
          }
          ViewModelProvider(modelOwner.viewModelStore, factory)[
            "insights-${runtime.demoEntryId ?: System.identityHashCode(cachePermit)}",
            InsightsModel::class.java]
        }
      }
    DisposableEffect(insightsModel) {
      val expectedPermit = cachePermit
      onDispose {
        if (
          cacheAccountId == null ||
            !runtime.isActive(cacheAccountId) ||
            (demo == null && session?.cachePermit?.value !== expectedPermit)
        )
          insightsModel?.endSession()
      }
    }
    val insights =
      key(insightsModel) { insightsModel?.state?.collectAsState()?.value ?: InsightsUiState() }
    SideEffect {
      if (cacheAccountId != null && runtime.isActive(cacheAccountId))
        insightsSelection = insights.selection()
    }
    LaunchedEffect(insightsModel, backStack.lastOrNull() == Insights, debateOnline) {
      if (backStack.lastOrNull() == Insights) insightsModel?.beginVisit(debateOnline)
    }
    var momotalkSelection by remember(cacheAccountId) { mutableStateOf(MomotalkSelection()) }
    val momotalkModel =
      remember(cacheAccountId, cachePermit, modelOwner) {
        cacheAccountId?.let { owner ->
          val factory = viewModelFactory {
            initializer {
              createMomotalkModel(
                context.applicationContext,
                runtime,
                owner,
                cachePermit,
                momotalkSelection,
              )
            }
          }
          ViewModelProvider(modelOwner.viewModelStore, factory)[
            "momotalk-${runtime.demoEntryId ?: System.identityHashCode(cachePermit)}",
            MomotalkModel::class.java]
        }
      }
    DisposableEffect(momotalkModel) {
      val expectedPermit = cachePermit
      onDispose {
        if (
          cacheAccountId == null ||
            !runtime.isActive(cacheAccountId) ||
            (demo == null && session?.cachePermit?.value !== expectedPermit)
        )
          momotalkModel?.endSession()
      }
    }
    val momotalk =
      key(momotalkModel) { momotalkModel?.state?.collectAsState()?.value ?: MomotalkUiState() }
    SideEffect {
      if (cacheAccountId != null && runtime.isActive(cacheAccountId))
        momotalkSelection = momotalk.selection()
    }
    val momotalkRoute = backStack.lastOrNull()
    LaunchedEffect(momotalkModel, momotalkRoute, debateOnline) {
      when (momotalkRoute) {
        Momotalk -> momotalkModel?.open(debateOnline)
        is MomotalkRoom ->
          momotalkModel?.open(debateOnline, momotalkRoute.weekId, momotalkRoute.roomId)
        else -> Unit
      }
    }
    val debateModel =
      remember(cacheAccountId, modelOwner) {
        cacheAccountId?.let { owner ->
          val factory = viewModelFactory {
            initializer {
              if (demo != null)
                return@initializer DebateSubmissionModel(
                  { runtime.isActive(owner) },
                  demo::load,
                  demo::save,
                  { id, question -> demo.submit(id, question) },
                  demo::find,
                  {},
                  demo::list,
                  importImage = demo::importImage,
                  readImage = demo::readImage,
                  sendWithImages = demo::submit,
                )
              val client = DebateRequestsClient()
              val uploads = DebateAttachmentsClient()
              // Kotlin lazy retries an initializer that throws; a transient open failure
              // must not permanently disable this account's retained model.
              val store = lazy {
                DebateWorkspaceStore.open(context.applicationContext, runtime::isActive)
              }
              suspend fun sendWithAttachments(
                id: String,
                question: String,
                images: List<DraftAttachment>,
                parentRecordId: String? = null,
              ): DebateRequest =
                session?.withAuthorizedToken { token ->
                  if (!hasValidatedDebateNetwork(context))
                    throw DebateRequestException(DebateFailure.UNAVAILABLE)
                  if (!runtime.isActive(owner))
                    throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                  uploads.prepare(token, id, images, parentRecordId) {
                    store.value.image(owner, it)
                  }
                  if (!runtime.isActive(owner))
                    throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                  client.submit(token, id, question, images.map { it.attachmentId }, parentRecordId)
                } ?: throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
              DebateSubmissionModel(
                { runtime.isActive(owner) },
                { store.value.load(owner) },
                { store.value.save(owner, it) },
                { id, question ->
                  session?.withAuthorizedToken {
                    if (!hasValidatedDebateNetwork(context))
                      throw DebateRequestException(DebateFailure.UNAVAILABLE)
                    if (!runtime.isActive(owner))
                      throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                    client.submit(it, id, question)
                  } ?: throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                },
                { id ->
                  class Lookup(val value: DebateRequest?)
                  val result =
                    session?.withAuthorizedToken {
                      if (!runtime.isActive(owner))
                        throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                      Lookup(client.find(it, id))
                    } ?: throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                  result.value
                },
                {
                  if (store.isInitialized()) store.value.close()
                  client.close()
                  uploads.close()
                },
                { cursor ->
                  session?.withAuthorizedToken {
                    if (!runtime.isActive(owner))
                      throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                    client.list(it, cursor)
                  } ?: throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                },
                authenticationRequired = { session?.onAuthenticationRequired() },
                importImage = { store.value.importImage(owner, it) },
                readImage = { store.value.image(owner, it) },
                sendWithImages = { id, question, images ->
                  sendWithAttachments(id, question, images)
                },
                sendFollowUp = ::sendWithAttachments,
                control = { id, action, operationId, attemptToken ->
                  session?.withAuthorizedToken { token ->
                    if (!hasValidatedDebateNetwork(context))
                      throw DebateRequestException(DebateFailure.UNAVAILABLE)
                    if (!runtime.isActive(owner))
                      throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                    client.control(token, id, action, operationId, attemptToken)
                  } ?: throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                },
                findControl = { id, operationId ->
                  class Lookup(val value: DebateControlResponse?)
                  val result =
                    session?.withAuthorizedToken { token ->
                      if (!runtime.isActive(owner))
                        throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                      Lookup(client.findControl(token, id, operationId))
                    } ?: throw DebateRequestException(DebateFailure.AUTH_REQUIRED)
                  result.value
                },
              )
            }
          }
          ViewModelProvider(modelOwner, factory)[
            "debate-${runtime.demoEntryId ?: owner}", DebateSubmissionModel::class.java]
        }
      }
    LaunchedEffect(cacheAccountId, pendingDestination) {
      val request = pendingDestination ?: return@LaunchedEffect
      val owner = cacheAccountId ?: return@LaunchedEffect
      if (session?.consumeDestination(request, owner) != true) return@LaunchedEffect
      if (request.returnTo != STUDENT_GALLERY_PATH) {
        backStack.openRecord(request.returnTo.removePrefix("/records/"))
      } else if (backStack.lastOrNull() == DebateCompose && debateModel != null) {
        debateModel.flush {
          if (
            runtime.isActive(owner) &&
              backStack.lastOrNull() == DebateCompose &&
              session.pendingDestination.value == null
          )
            backStack.openStudentGallery()
        }
      } else {
        backStack.openStudentGallery()
      }
    }
    var previousDebateModel by remember { mutableStateOf<DebateSubmissionModel?>(null) }
    if (previousDebateModel !== debateModel) {
      previousDebateModel?.hide()
      previousDebateModel = debateModel
    }
    LaunchedEffect(debateModel) { debateModel?.restore() }
    val debate = debateModel?.state?.collectAsState()?.value ?: DebateSubmissionState()
    val debateImages = debateModel?.images?.collectAsState()?.value.orEmpty()
    val debateStatus = debateModel?.status?.collectAsState()?.value ?: DebateStatusState()
    val debateHistory = debateModel?.history?.collectAsState()?.value ?: DebateHistoryState()
    LaunchedEffect(debate.failure, debateStatus.failure, debateHistory.failure) {
      if (
        listOf(debate.failure, debateStatus.failure, debateHistory.failure)
          .contains(DebateFailure.AUTH_REQUIRED)
      )
        session?.onAuthenticationRequired()
    }
    var historyRefresh by remember(cacheAccountId) { mutableStateOf(0) }
    var historyMore by remember(cacheAccountId) { mutableStateOf(false) }
    val foregroundLifecycle = LocalLifecycleOwner.current.lifecycle
    val debateRoute = backStack.lastOrNull()
    var openingDebateComposer by rememberSaveable { mutableStateOf(false) }
    var newDebateDraftConflict by remember(cacheAccountId) { mutableStateOf(false) }
    var sharedDraftConflict by
      remember(cacheAccountId) { mutableStateOf<PendingDebateImageShare?>(null) }
    fun openSharedDebate(request: PendingDebateImageShare, replaceDraft: Boolean = false) {
      val model = debateModel ?: return
      val owner = cacheAccountId ?: return
      if (
        !runtime.isActive(owner) ||
          runtime.pendingImageShare.value !== request ||
          (request.accountId != null && request.accountId != owner)
      )
        return
      when (model.prepareDraft(parentRecordId = null, replaceDraft = replaceDraft)) {
        DebateDraftPreparation.Ready -> {
          runtime.discardDebateImageShare(request)
          sharedDraftConflict = null
          newDebateDraftConflict = false
          openingDebateComposer = false
          if (backStack.lastOrNull() != DebateCompose || backStack.size != 2) {
            backStack.closeRecord()
            backStack.add(DebateCompose)
          }
          model.addImages(request.share.uris)
        }
        DebateDraftPreparation.Conflict -> sharedDraftConflict = request
        DebateDraftPreparation.Blocked -> {
          val id = model.state.value.workspace?.requestId ?: return
          runtime.discardDebateImageShare(request)
          sharedDraftConflict = null
          backStack.closeRecord()
          backStack.add(DebateRequestStatus(id))
          Toast.makeText(context, R.string.debate_share_blocked, Toast.LENGTH_LONG).show()
        }
      }
    }
    LaunchedEffect(
      pendingImageShare,
      cacheAccountId,
      debate.workspace != null,
      debate.busy,
      debate.failure,
    ) {
      val request = pendingImageShare ?: return@LaunchedEffect
      if (request.share.uris.isEmpty()) {
        if (runtime.discardDebateImageShare(request)) {
          Toast.makeText(context, R.string.attachment_invalid, Toast.LENGTH_LONG).show()
        }
      } else if (
        cacheAccountId != null && request.accountId != null && request.accountId != cacheAccountId
      ) {
        runtime.discardDebateImageShare(request)
      } else if (
        cacheAccountId != null &&
          debate.workspace == null &&
          debate.failure == DebateFailure.STORAGE
      ) {
        if (runtime.discardDebateImageShare(request)) {
          Toast.makeText(context, R.string.debate_storage_error, Toast.LENGTH_LONG).show()
        }
      } else if (debate.workspace != null && !debate.busy) {
        openSharedDebate(request)
      }
    }
    val followUpDraftBusy =
      debate.busy &&
        debate.workspace?.let { it.parentRecordId != null && it.requestId == null } == true
    LaunchedEffect(
      cacheAccountId,
      debate.workspace != null,
      debate.workspace?.requestId,
      debateRoute,
      followUpDraftBusy,
    ) {
      if (debateRoute != RecordsList) newDebateDraftConflict = false
      if (backStack.lastOrNull() != DebateCompose) {
        openingDebateComposer = false
        return@LaunchedEffect
      }
      if (cacheAccountId == null || !runtime.isActive(cacheAccountId)) return@LaunchedEffect
      val model = debateModel ?: return@LaunchedEffect
      val workspace = model.state.value.workspace ?: return@LaunchedEffect
      val id = workspace.requestId
      // Apply the + intent once after local restoration. Later submissions open their own status.
      if (openingDebateComposer && id == null && workspace.parentRecordId != null) {
        when (model.prepareDraft(parentRecordId = null)) {
          DebateDraftPreparation.Ready -> Unit
          DebateDraftPreparation.Conflict -> {
            openingDebateComposer = false
            newDebateDraftConflict = true
            backStack.removeLastOrNull()
            return@LaunchedEffect
          }
          DebateDraftPreparation.Blocked -> return@LaunchedEffect
        }
      }
      if (openingDebateComposer && id != null && workspace.pendingControl?.requestId != id) {
        // Polling stops when the status screen closes, so its last receipt may be stale.
        if (debateOnline && workspace.receipt?.terminal == false) {
          // A restored workspace can be visible while its attachment previews still load.
          model.awaitRestoration()
          if (backStack.lastOrNull() != DebateCompose || !runtime.isActive(cacheAccountId))
            return@LaunchedEffect
          withTimeoutOrNull(3_000) { model.refreshStatus(id) }
        }
        if (backStack.lastOrNull() != DebateCompose || !runtime.isActive(cacheAccountId))
          return@LaunchedEffect
        if (model.state.value.workspace?.requestId == id && model.newDraft()) {
          openingDebateComposer = false
          return@LaunchedEffect
        }
      }
      openingDebateComposer = false
      if (id != null) {
        backStack[backStack.lastIndex] = DebateRequestStatus(id)
      }
    }
    LaunchedEffect(
      debateModel,
      debateRoute,
      debateOnline,
      historyRefresh,
      debate.busy && !debateStatus.controlPending && !debateStatus.controlBusy,
      debateStatus.controlBusy,
      debateStatus.controlPending,
    ) {
      if (!debateOnline) return@LaunchedEffect
      foregroundLifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
        when (val route = debateRoute) {
          is DebateRequestStatus -> {
            do {
              debateModel?.refreshStatus(route.requestId)
              val latest = debateModel?.status?.value
              if (
                latest?.requestId == route.requestId &&
                  latest.request?.terminal == true &&
                  !latest.controlPending &&
                  !latest.controlBusy
              )
                break
              if (
                latest?.failure in
                  setOf(
                    DebateFailure.NOT_FOUND,
                    DebateFailure.AUTH_REQUIRED,
                    DebateFailure.REAUTH_REQUIRED,
                    DebateFailure.FORBIDDEN,
                    DebateFailure.INVALID_RESPONSE,
                  )
              )
                break
              delay(if (demo != null) 1_000 else 5_000)
            } while (true)
          }
          DebateRequests -> {
            debateModel?.refreshHistory(more = historyMore)
            historyMore = false
          }
          else -> Unit
        }
      }
    }
    val normalRecords =
      remember(context.applicationContext, runtime) {
        if (demo != null) null
        else
          try {
            openRecords(context.applicationContext, runtime::isActive)
          } catch (_: Exception) {
            null
          }
      }
    val records: RecordsReader? = demo ?: normalRecords
    DisposableEffect(normalRecords) { onDispose { normalRecords?.close() } }
    val galleryOwner = cacheAccountId?.takeIf { demo == null && StudentGalleryRoute in backStack }
    // A cold start without connectivity can restore a permit but cannot enter SignedIn.
    // Retry the session once on gallery entry or reconnection, never in a response loop.
    LaunchedEffect(galleryOwner, networkAvailable) {
      if (galleryOwner != null && networkAvailable) session?.retry()
    }
    LaunchedEffect(galleryOwner, signedIn, connection) {
      if (galleryOwner != null && signedIn) {
        RecordSyncScheduler.downloadGallery(context.applicationContext, connection)
      }
    }
    val studentGallery =
      remember(runtime, galleryOwner, cachePermit, normalRecords) {
        galleryOwner?.let {
          createStudentGallery(
            runtime,
            it,
            cachePermit,
            normalRecords,
            networkAvailable = { hasValidatedDebateNetwork(context.applicationContext) },
          )
        }
      }
    DisposableEffect(studentGallery) {
      onDispose { studentGallery?.close() }
    }
    // Keep the same account's saved preview during a foreground session check.
    // Permission loss, account change, or navigation drops it immediately.
    var record by
      remember(cacheAccountId, selectedRecordId) {
        mutableStateOf<RecordPreviewState>(RecordPreviewState.Idle)
      }
    var recordRetry by remember { mutableStateOf(0) }
    var listRetry by remember { mutableStateOf(0) }
    var recordList by remember { mutableStateOf<RecordListState>(RecordListState.Idle) }
    // Search text and decrypted snapshots are account-bound memory, never SavedState.
    var listQuery by remember(cacheAccountId) { mutableStateOf(RecordListQuery()) }
    var savedEntries by remember(cacheAccountId) { mutableStateOf<List<RecordListEntry>?>(null) }
    var showingRecent by remember(cacheAccountId) { mutableStateOf(false) }
    val requesters = remember(savedEntries) { recordRequesterChoices(savedEntries.orEmpty()) }
    var searching by remember(cacheAccountId) { mutableStateOf(false) }
    var listOwner by remember { mutableStateOf<String?>(null) }
    var syncState by remember { mutableStateOf<RecordSyncState>(RecordSyncState.Idle) }
    val cacheIsEmpty = savedEntries?.isEmpty() == true
    val seedDenial = remember(session) { StartupSeedDenial() }
    var emptyFirstPage by remember(cacheAccountId, sessionState) { mutableStateOf(false) }
    LaunchedEffect(cacheAccountId, sessionState, cacheIsEmpty) {
      if (sessionState == SessionState.SigningOut || sessionState is SessionState.SignedOut)
        seedDenial.accountId = null
      val owner = cacheAccountId ?: return@LaunchedEffect
      val activeSession = session ?: return@LaunchedEffect
      val repository = normalRecords ?: return@LaunchedEffect
      if (!cacheIsEmpty || sessionState !is SessionState.SignedIn || seedDenial.accountId == owner)
        return@LaunchedEffect
      try {
        val page =
          activeSession.withAuthorizedToken { token ->
            repository.seedRecentRecords(
              token,
              owner,
              onSaved = RecordSyncScheduler::cacheChanged,
            ) {
              activeSession.state.value === sessionState
            }
          } ?: return@LaunchedEffect
        if (page.items.isEmpty()) emptyFirstPage = page.nextCursor == null
      } catch (error: RecordReadException) {
        // A list 401 starts another session check. Avoid looping if that check accepts the token.
        // withAuthorizedToken already suppresses failures from a replaced credential.
        if (error.serverRejectedSession) {
          seedDenial.accountId = owner
          activeSession.onAuthenticationRequired()
        }
      }
    }
    LaunchedEffect(cacheAccountId, signedIn) {
      if (cacheAccountId != null && signedIn) {
        if (demo == null) RecordSyncScheduler.schedule(context)
      }
    }
    LaunchedEffect(cacheAccountId) {
      syncState = if (demo != null) RecordSyncState.Completed else RecordSyncState.Idle
      if (cacheAccountId != null && demo == null) {
        RecordSyncScheduler.states(context).collect { status ->
          syncState = status
          if ((status as? RecordSyncState.Failed)?.reason == RecordReadFailure.AUTH_REQUIRED) {
            session?.onSyncAuthenticationRequired()
          }
        }
      }
    }
    LaunchedEffect(cacheAccountId) {
      if (cacheAccountId != null) {
        // Initial local loading already includes older saves. Only new committed changes,
        // not WorkManager start/progress/end bookkeeping, invalidate the current snapshot.
        if (demo != null) {
          var observed = demo.changes.value
          demo.changes.collect { generation ->
            if (generation != observed) {
              observed = generation
              listRetry++
            }
          }
          return@LaunchedEffect
        }
        var observed = RecordSyncScheduler.cacheChanges.value
        RecordSyncScheduler.cacheChanges.collect { generation ->
          if (generation != observed) {
            observed = generation
            listRetry++
          }
        }
      }
    }
    LaunchedEffect(cacheAccountId) {
      if (cacheAccountId == null) {
        listOwner = null
        recordList = RecordListState.Idle
        return@LaunchedEffect
      }
      if (listOwner != cacheAccountId) recordList = RecordListState.Idle
      listOwner = cacheAccountId
      // Finish the current local read; progress only queues the latest reload.
      // collectLatest / effect keys based on progress would starve a slow decrypted read.
      snapshotFlow { listRetry }
        .conflate()
        .collect {
          val saved =
            try {
              when {
                normalRecords != null && savedEntries.isNullOrEmpty() && listQuery.isDefault ->
                  normalRecords.cachedRecords(cacheAccountId) { recent, total ->
                    if (runtime.isActive(cacheAccountId) && listQuery.isDefault) {
                      showingRecent = true
                      recordList =
                        RecordListState.Ready.fromSaved(
                          recent,
                          recordList as? RecordListState.Ready,
                          total,
                        )
                    }
                  }
                records != null -> records.cachedRecords(cacheAccountId)
                else -> throw RecordReadException(RecordReadFailure.STORAGE_UNAVAILABLE)
              }
            } catch (error: RecordReadException) {
              if (runtime.isActive(cacheAccountId)) {
                showingRecent = false
                recordList = RecordListState.Error(error.failure)
              }
              return@collect
            }
          if (!runtime.isActive(cacheAccountId)) return@collect
          if (saved.isEmpty()) showingRecent = false
          savedEntries = saved
        }
    }
    LaunchedEffect(cacheAccountId, listQuery) {
      if (cacheAccountId == null) return@LaunchedEffect
      val query = listQuery
      searching = query.searchesText
      try {
        if (query.searchesText) delay(250) // Coalesce typing without any network request.
        // Progress may queue a new snapshot, but must not continually cancel a decrypted search.
        snapshotFlow { savedEntries }
          .conflate()
          .collect { saved ->
            if (saved == null) return@collect
            searching = query.searchesText
            val selected =
              try {
                records?.queryCachedRecords(cacheAccountId, saved, query)
                  ?: throw RecordReadException(RecordReadFailure.STORAGE_UNAVAILABLE)
              } catch (error: RecordReadException) {
                if (runtime.isActive(cacheAccountId)) {
                  showingRecent = false
                  recordList = RecordListState.Error(error.failure)
                }
                searching = false
                return@collect
              }
            if (!runtime.isActive(cacheAccountId) || (showingRecent && saved.isEmpty()))
              return@collect
            showingRecent = false
            val status = syncState
            recordList =
              if (
                saved.isEmpty() &&
                  query.isDefault &&
                  currentSessionState != SessionState.Unavailable &&
                  status is RecordSyncState.Failed
              ) {
                RecordListState.Error(status.reason)
              } else if (
                saved.isEmpty() &&
                  query.isDefault &&
                  currentSessionState != SessionState.Unavailable &&
                  status != RecordSyncState.Completed
              )
                RecordListState.Idle
              else
                RecordListState.Ready.fromSaved(
                  selected,
                  recordList as? RecordListState.Ready,
                  saved.size,
                )
            searching = false
          }
      } finally {
        searching = false
      }
    }
    // Empty-list completion/errors must still change the presentation, without decrypting or
    // searching the same saved entries again just because worker/session state changed.
    LaunchedEffect(
      cacheAccountId,
      syncState,
      currentSessionState == SessionState.Unavailable,
      savedEntries?.isEmpty(),
      listQuery,
      showingRecent,
      emptyFirstPage,
    ) {
      if (
        cacheAccountId == null ||
          !runtime.isActive(cacheAccountId) ||
          showingRecent ||
          savedEntries?.isEmpty() != true ||
          !listQuery.isDefault
      )
        return@LaunchedEffect
      recordList =
        when {
          currentSessionState == SessionState.Unavailable ||
            syncState == RecordSyncState.Completed ->
            RecordListState.Ready.fromSaved(emptyList(), recordList as? RecordListState.Ready)
          syncState is RecordSyncState.Failed ->
            RecordListState.Error((syncState as RecordSyncState.Failed).reason)
          emptyFirstPage ->
            RecordListState.Ready.fromSaved(emptyList(), recordList as? RecordListState.Ready)
          else -> RecordListState.Idle
        }
    }

    var gatedRelatedRecord by rememberSaveable { mutableStateOf<String?>(null) }
    LaunchedEffect(cacheAccountId, selectedRecordId) {
      if (cacheAccountId != null && selectedRecordId != null) {
        snapshotFlow {
          Triple(
            recordRetry,
            listRetry,
            currentSignedIn && (gatedRelatedRecord != selectedRecordId || currentNetworkAvailable),
          )
        }
          .conflate()
          .collect { (_, _, canFetch) ->
            if (record !is RecordPreviewState.Ready) record = RecordPreviewState.Loading
            val loaded =
              try {
                val saved = records?.cachedRecord(cacheAccountId, selectedRecordId)
                if (saved != null) RecordPreviewState.Ready(saved, saved = true)
                else if (!canFetch) RecordPreviewState.Empty
                else
                  try {
                    val result = session?.withAuthorizedToken {
                      normalRecords?.record(it, cacheAccountId, selectedRecordId)
                        ?: throw RecordReadException(RecordReadFailure.STORAGE_UNAVAILABLE)
                    }
                    when (result) {
                      null -> RecordPreviewState.Idle
                      RecordReadResult.Empty ->
                        RecordPreviewState.Error(RecordReadFailure.INVALID_RESPONSE)
                      is RecordReadResult.Found -> RecordPreviewState.Ready(result.preview)
                    }
                  } catch (error: RecordReadException) {
                    if (error.failure == RecordReadFailure.NOT_FOUND) listRetry++
                    throw error
                  }
              } catch (error: RecordReadException) {
                if (error.failure == RecordReadFailure.AUTH_REQUIRED)
                  session?.onAuthenticationRequired()
                RecordPreviewState.Error(error.failure)
              }
            if (runtime.isActive(cacheAccountId)) record = loaded
          }
      }
    }
    var recordImages by
      remember(cacheAccountId, selectedRecordId) {
        mutableStateOf<List<RecordImagePresentation>>(emptyList())
      }
    var imageRetry by remember { mutableStateOf(0) }
    val currentImages by rememberUpdatedState(recordImages)
    DisposableEffect(cacheAccountId, selectedRecordId) {
      onDispose { currentImages.forEach { it.bytes?.fill(0) } }
    }
    val imageReferences = (record as? RecordPreviewState.Ready)?.preview?.privateImages().orEmpty()
    val imageRecordReady = record is RecordPreviewState.Ready
    val imageIdentity = imageReferences.joinToString("|") { "${it.imageId}:${it.sha256}" }
    LaunchedEffect(
      cacheAccountId,
      selectedRecordId,
      imageRecordReady,
      imageIdentity,
      signedIn,
      imageRetry,
    ) {
      val owner = cacheAccountId ?: return@LaunchedEffect
      val id = selectedRecordId ?: return@LaunchedEffect
      // Idle/Loading has no attachment manifest yet. Treating it as an empty record
      // prunes the saved originals before the local detail read can use them.
      if (!imageRecordReady) return@LaunchedEffect
      if (!runtime.isActive(owner)) return@LaunchedEffect
      val previous = recordImages.associateBy { it.image.imageId }
      var loaded = imageReferences.map { image ->
        previous[image.imageId]?.takeIf { it.image.sameImage(image) && it.bytes != null }
          ?: RecordImagePresentation(image, loading = true)
      }
      recordImages = loaded
      for (index in imageReferences.indices) {
        if (loaded[index].bytes != null) continue
        val image = imageReferences[index]
        var bytes: ByteArray? = null
        val next =
          try {
            bytes =
              try {
                records?.cachedAttachment(owner, id, image)
              } catch (error: RecordImageException) {
                if (!signedIn) throw error else null
              }
            if (bytes == null) {
              if (demo != null) throw RecordImageException(RecordImageFailure.STORAGE)
              if (!signedIn) throw RecordImageException(RecordImageFailure.OFFLINE)
              bytes =
                session?.withAuthorizedToken { token ->
                  normalRecords?.cacheAttachment(token, owner, id, image)
                    ?: throw RecordImageException(RecordImageFailure.STORAGE)
                } ?: throw RecordReadException(RecordReadFailure.AUTH_REQUIRED)
            }
            if (!runtime.isActive(owner)) {
              bytes?.fill(0)
              return@LaunchedEffect
            }
            RecordImagePresentation(image, bytes)
          } catch (error: CancellationException) {
            bytes?.fill(0)
            throw error
          } catch (error: RecordImageException) {
            RecordImagePresentation(image, failure = error.failure)
          } catch (error: RecordReadException) {
            if (error.failure == RecordReadFailure.AUTH_REQUIRED)
              session?.onAuthenticationRequired()
            RecordImagePresentation(image, failure = RecordImageFailure.UNAVAILABLE)
          } catch (_: Exception) {
            RecordImagePresentation(image, failure = RecordImageFailure.STORAGE)
          }
        if (!runtime.isActive(owner)) {
          next.bytes?.fill(0)
          return@LaunchedEffect
        }
        loaded = loaded.toMutableList().also { it[index] = next }
        recordImages = loaded
      }
      try {
        normalRecords?.pruneAttachments(owner, id, imageReferences)
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        /* Retain completed originals if cleanup fails. */
      }
    }
    var showFollowUpsFor by rememberSaveable { mutableStateOf<String?>(null) }
    var followUpDraftConflict by
      remember(cacheAccountId, selectedRecordId) { mutableStateOf<String?>(null) }
    val hasReadyRecord = record is RecordPreviewState.Ready
    val showingRecord = backStack.lastOrNull() is RecordDetail
    val selectedOwner = cacheAccountId
    val selectedId = selectedRecordId
    val savedChildren =
      remember(selectedId, savedEntries) {
        savedEntries
          .orEmpty()
          .asSequence()
          .filter { it.parentRecordId == selectedId && selectedId != null }
          .sortedWith(
            compareByDescending<RecordListEntry> { it.completedAt }
              .thenByDescending { it.recordId },
          )
          .map { RecordFollowUpSummary(it.recordId, it.questionPreview, it.completedAt.toString()) }
          .toList()
      }
    var branchPage by
      remember(selectedOwner, selectedId) { mutableStateOf<RecordFollowUpsPage?>(null) }
    var branchRequest by
      remember(selectedOwner, selectedId) { mutableStateOf<Pair<Int, String?>>(0 to null) }
    var branchLoading by remember(selectedOwner, selectedId) { mutableStateOf(false) }
    var branchError by remember(selectedOwner, selectedId) { mutableStateOf(false) }
    val branchOnline = demo == null && signedIn && networkAvailable
    LaunchedEffect(
      selectedOwner,
      selectedId,
      hasReadyRecord,
      showingRecord,
      branchOnline,
      branchRequest,
    ) {
      if (
        selectedOwner == null ||
          selectedId == null ||
          !hasReadyRecord ||
          !showingRecord ||
          !branchOnline
      )
        return@LaunchedEffect
      val cursor = branchRequest.second
      branchLoading = true
      branchError = false
      try {
        val page =
          session?.withAuthorizedToken { token ->
            normalRecords?.followUps(token, selectedOwner, selectedId, cursor)
              ?: throw RecordReadException(RecordReadFailure.STORAGE_UNAVAILABLE)
          } ?: return@LaunchedEffect
        if (
          runtime.isActive(selectedOwner) &&
            (backStack.lastOrNull() as? RecordDetail)?.recordId == selectedId
        ) {
          val previousItems = if (cursor == null) emptyList() else branchPage?.items.orEmpty()
          branchPage =
            RecordFollowUpsPage(
              page.schemaVersion,
              (previousItems + page.items).distinctBy { it.recordId },
              page.nextCursor,
              page.followUpAvailable,
            )
        }
      } catch (error: RecordReadException) {
        if (runtime.isActive(selectedOwner)) {
          branchError = true
          if (error.failure == RecordReadFailure.AUTH_REQUIRED) session?.onAuthenticationRequired()
        }
      } finally {
        branchLoading = false
      }
    }
    val related =
      if (selectedOwner == null || !hasReadyRecord) RecordRelatedState()
      else
        RecordRelatedState(
          items = if (branchOnline) branchPage?.items ?: savedChildren else savedChildren,
          nextCursor = branchPage?.nextCursor.takeIf { branchOnline },
          canStart = branchOnline && !branchError && branchPage?.followUpAvailable == true,
          loading = branchOnline && branchLoading,
          failed = branchOnline && branchError,
          offline = !branchOnline && demo == null,
        )
    val parentId = debate.workspace?.parentRecordId
    var followUpParent by
      remember(cacheAccountId, parentId) { mutableStateOf<RecordPreview?>(null) }
    LaunchedEffect(cacheAccountId, parentId, listRetry) {
      if (cacheAccountId == null || parentId == null) return@LaunchedEffect
      val preview =
        try {
          records?.cachedRecord(cacheAccountId, parentId)
        } catch (_: RecordReadException) {
          null
        }
      if (runtime.isActive(cacheAccountId)) followUpParent = preview
    }
    val visibleRecord =
      (record as? RecordPreviewState.Ready)?.let {
        RecordPreviewState.Ready(it.preview, it.saved, it.updating, it.refreshFailure, recordImages)
      } ?: record
    val visibleList =
      if (
        cacheAccountId != null &&
          listOwner == cacheAccountId &&
          (!showingRecent || listQuery.isDefault)
      )
        recordList
      else RecordListState.Idle
    return BootstrapScreen.State(
      themeChoice,
      sessionState,
      visibleList,
      visibleRecord,
      selectedRecordId,
      syncState,
      canReadRecords = cacheAccountId != null,
      listQuery = listQuery,
      searching = searching,
      requesters = if (cacheAccountId != null) requesters else emptyList(),
      loginCompletion = loginCompletion,
      backStack = backStack.toList(),
      recordOwner = cacheAccountId,
      debate =
        if (openingDebateComposer && debateRoute == DebateCompose && debate.workspace != null)
          DebateSubmissionState()
        else debate,
      debateStatus = debateStatus,
      debateHistory = debateHistory,
      debateOnline = debateOnline,
      debateImages = debateImages,
      demoEntryId = runtime.demoEntryId,
      publicPageError = publicPageError,
      insights = insights,
      momotalk = momotalk,
      studentGallery = studentGallery,
      loadMomotalkAnimation = { week, room, imageKey ->
        momotalkModel?.loadAnimation(week, room, imageKey)
      },
      related = related,
      showFollowUpsFor = showFollowUpsFor,
      followUpDraftConflict = followUpDraftConflict,
      newDebateDraftConflict =
        (newDebateDraftConflict && debateRoute == RecordsList) ||
          (sharedDraftConflict != null && sharedDraftConflict === pendingImageShare),
      followUpParent = followUpParent,
    ) { event ->
      when (event) {
        is BootstrapScreen.Event.SelectTheme -> themeChoice = event.choice
        BootstrapScreen.Event.EnterDemo -> runtime.enterDemo()
        BootstrapScreen.Event.ExitDemo -> runtime.exitDemo()
        BootstrapScreen.Event.ResetDemo -> runtime.resetDemo()
        is BootstrapScreen.Event.OpenPublicPage ->
          runtime.openPublicPage(event.page) {
            publicPageError = !launchRecordsPublicPage(context, it)
          }
        is BootstrapScreen.Event.OpenWebPage ->
          runtime.openWebPage(event.page) {
            publicPageError = !launchRecordsWebPage(context, it)
          }
        BootstrapScreen.Event.Login ->
          if (
            session?.beginLogin(
              session?.pendingDestination?.value?.returnTo
                ?: selectedRoute?.let { "/records/${it.recordId}" }
                ?: "/",
            ) == true
          ) {
            try {
              launcher.launch(requireNotNull(session).loginDestination)
            } catch (_: ActivityNotFoundException) {
              session?.loginResult(MobileLoginStep.Finished(MobileLoginStatus.BROWSER_UNAVAILABLE))
            }
          }
        BootstrapScreen.Event.Logout ->
          if (cacheAccountId?.let(runtime::isActive) ?: (session?.offlineCacheAccountId == null)) {
            // Clear synchronously before IO or another callback can observe the previous selection.
            runtime.pendingImageShare.value?.let(runtime::discardDebateImageShare)
            backStack.closeRecord()
            stackOwner = null
            session?.logout()
          }
        BootstrapScreen.Event.Retry -> session?.retry()
        BootstrapScreen.Event.RetryRecordImages -> imageRetry++
        BootstrapScreen.Event.RetryRecord -> {
          recordRetry++
          if (demo != null) listRetry++
          else if (!signedIn) session?.retry() else RecordSyncScheduler.syncNow(context)
        }
        BootstrapScreen.Event.RefreshRecords ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              backStack.lastOrNull() == RecordsList &&
              session?.pendingDestination?.value == null &&
              syncState != RecordSyncState.Running
          ) {
            // Queue the existing delta sync; keep the saved list, query, and scroll position.
            // Check the live stack/request/permit even when an older UI callback is retained.
            if (demo != null) listRetry++ else RecordSyncScheduler.syncNow(context)
          }
        BootstrapScreen.Event.RecordsAuthRequired -> session?.onAuthenticationRequired()
        is BootstrapScreen.Event.OpenRecord ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              event.recordId in ((visibleList as? RecordListState.Ready)?.loadedIds ?: emptySet())
          ) {
            showFollowUpsFor = null
            gatedRelatedRecord = null
            backStack.openRecord(event.recordId)
          }
        is BootstrapScreen.Event.OpenRecordFollowUps ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              event.recordId in ((visibleList as? RecordListState.Ready)?.loadedIds ?: emptySet())
          ) {
            showFollowUpsFor = event.recordId
            gatedRelatedRecord = null
            backStack.openRecord(event.recordId)
          }
        is BootstrapScreen.Event.OpenRelatedRecord ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              dev.pitekusu.shittim.records.auth.mobileOpaqueValue.matches(event.targetId) &&
              event.sourceId != event.targetId
          ) {
            if (event.fromList) {
              if (
                (visibleList as? RecordListState.Ready)?.parentById?.get(event.sourceId) ==
                  event.targetId
              ) {
                showFollowUpsFor = null
                gatedRelatedRecord = event.targetId
                backStack.openRecord(event.targetId)
              }
            } else if (
              (backStack.lastOrNull() as? RecordDetail)?.recordId == event.sourceId &&
                ((record as? RecordPreviewState.Ready)?.preview?.parentRecordId == event.targetId ||
                  related.items.any { it.recordId == event.targetId })
            ) {
              gatedRelatedRecord = event.targetId
              backStack.openRelatedRecord(event.targetId)
            }
          }
        is BootstrapScreen.Event.LoadRecordFollowUps ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              branchOnline &&
              !branchLoading &&
              (backStack.lastOrNull() as? RecordDetail)?.recordId == event.recordId
          ) {
            val cursor = if (event.more) branchPage?.nextCursor else null
            if (!event.more || cursor != null) branchRequest = (branchRequest.first + 1) to cursor
          }
        is BootstrapScreen.Event.ComposeFollowUp ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              related.canStart &&
              (backStack.lastOrNull() as? RecordDetail)?.recordId == event.recordId
          ) {
            if (!event.replaceDraft || followUpDraftConflict == event.recordId) {
              followUpDraftConflict = null
              when (debateModel?.prepareDraft(event.recordId, event.replaceDraft)) {
                DebateDraftPreparation.Ready -> backStack.add(DebateCompose)
                DebateDraftPreparation.Conflict -> followUpDraftConflict = event.recordId
                DebateDraftPreparation.Blocked ->
                  debate.workspace?.requestId?.let { backStack.add(DebateRequestStatus(it)) }
                null -> Unit
              }
            }
          }
        BootstrapScreen.Event.DismissFollowUpDraftConflict -> followUpDraftConflict = null
        BootstrapScreen.Event.CloseRecord ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              backStack.lastOrNull() != RecordsList &&
              session?.pendingDestination?.value == null
          ) {
            if (backStack.lastOrNull() == DebateCompose)
              debateModel?.flush {
                if (backStack.lastOrNull() != DebateCompose) return@flush
                if (backStack.getOrNull(backStack.lastIndex - 1) is RecordDetail)
                  backStack.removeLastOrNull()
                else backStack.closeRecord()
              }
            else backStack.removeLastOrNull()
          }
        is BootstrapScreen.Event.SearchRecords -> listQuery = listQuery.copy(text = event.text)
        is BootstrapScreen.Event.SelectWinner -> listQuery = listQuery.copy(winner = event.winner)
        is BootstrapScreen.Event.SelectRequester ->
          listQuery = listQuery.copy(requesterName = event.displayName)
        is BootstrapScreen.Event.SelectOrder -> listQuery = listQuery.copy(order = event.order)
        BootstrapScreen.Event.ClearRecordQuery -> listQuery = RecordListQuery()
        BootstrapScreen.Event.ComposeDebate ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              backStack.lastOrNull() == RecordsList &&
              !newDebateDraftConflict
          ) {
            openingDebateComposer = true
            debateModel?.restore()
            backStack.add(DebateCompose)
          }
        BootstrapScreen.Event.DismissNewDebateDraftConflict -> {
          sharedDraftConflict?.let(runtime::discardDebateImageShare)
          sharedDraftConflict = null
          newDebateDraftConflict = false
        }
        BootstrapScreen.Event.ConfirmNewDebateDraft -> {
          val share = sharedDraftConflict
          if (share != null && share === pendingImageShare) {
            openSharedDebate(share, replaceDraft = true)
          } else if (
            newDebateDraftConflict &&
              cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              backStack.lastOrNull() == RecordsList &&
              session?.pendingDestination?.value == null &&
              debateModel?.prepareDraft(parentRecordId = null, replaceDraft = true) ==
                DebateDraftPreparation.Ready
          ) {
            newDebateDraftConflict = false
            backStack.add(DebateCompose)
          }
        }
        is BootstrapScreen.Event.EditDebate -> debateModel?.edit(event.question)
        is BootstrapScreen.Event.AddDebateImages ->
          if (backStack.lastOrNull() == DebateCompose) debateModel?.addImages(event.uris)
        is BootstrapScreen.Event.RemoveDebateImage ->
          if (backStack.lastOrNull() == DebateCompose) debateModel?.removeImage(event.attachmentId)
        BootstrapScreen.Event.DiscardMissingDebate ->
          if (debateOnline && cacheAccountId?.let(runtime::isActive) == true) {
            val route = backStack.lastOrNull()
            if (
              route == DebateCompose ||
                (route is DebateRequestStatus && route.requestId == debate.workspace?.requestId)
            ) {
              debateModel?.discardMissing {
                if (route is DebateRequestStatus && backStack.lastOrNull() == route)
                  backStack[backStack.lastIndex] = DebateCompose
              }
            }
          }
        is BootstrapScreen.Event.EditUnavailableFollowUp ->
          if (
            debateOnline &&
              cacheAccountId?.let(runtime::isActive) == true &&
              (backStack.lastOrNull() as? DebateRequestStatus)?.requestId == event.requestId &&
              debate.workspace?.requestId == event.requestId
          ) {
            debateModel?.discardMissing(returnAsNewDebate = true) {
              if ((backStack.lastOrNull() as? DebateRequestStatus)?.requestId == event.requestId)
                backStack[backStack.lastIndex] = DebateCompose
            }
          }
        BootstrapScreen.Event.SubmitDebate ->
          if (debateOnline && cacheAccountId?.let(runtime::isActive) == true) debateModel?.submit()
        BootstrapScreen.Event.CheckDebate ->
          if (debateOnline && cacheAccountId?.let(runtime::isActive) == true)
            debateModel?.reconcile()
        is BootstrapScreen.Event.ControlDebate ->
          if (
            debateOnline &&
              cacheAccountId?.let(runtime::isActive) == true &&
              demo == null &&
              backStack.lastOrNull() == DebateRequestStatus(event.requestId)
          ) {
            debateModel?.control(event.requestId, event.action)
          }
        is BootstrapScreen.Event.CheckDebateControl ->
          if (
            debateOnline &&
              cacheAccountId?.let(runtime::isActive) == true &&
              demo == null &&
              backStack.lastOrNull() == DebateRequestStatus(event.requestId)
          ) {
            historyRefresh++
          }
        is BootstrapScreen.Event.ResendDebateControl ->
          if (
            debateOnline &&
              cacheAccountId?.let(runtime::isActive) == true &&
              demo == null &&
              backStack.lastOrNull() == DebateRequestStatus(event.requestId)
          ) {
            debateModel?.resendControl(event.requestId)
          }
        BootstrapScreen.Event.RetryDebate ->
          if (debateModel?.state?.value?.workspace == null) {
            debateModel?.restore() // Encrypted local recovery also works offline.
          } else if (debateOnline && cacheAccountId?.let(runtime::isActive) == true)
            debateModel?.retryConfirmedMissing()
        BootstrapScreen.Event.NewDebateDraft ->
          if (cacheAccountId != null && runtime.isActive(cacheAccountId)) {
            if (debateModel?.newDraft() == true) {
              backStack.closeRecord()
              backStack.add(DebateCompose)
            }
          }
        BootstrapScreen.Event.ShowRecordsAbout ->
          if (
            demo == null &&
              cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              backStack.lastOrNull() != RecordsAbout
          ) {
            if (backStack.lastOrNull() == DebateCompose)
              debateModel?.flush {
                if (
                  backStack.lastOrNull() == DebateCompose &&
                    runtime.isActive(cacheAccountId) &&
                    session?.pendingDestination?.value == null
                )
                  backStack.add(RecordsAbout)
              }
            else backStack.add(RecordsAbout)
          }
        BootstrapScreen.Event.ShowStudentCollection ->
          if (
            demo == null &&
              cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              backStack.lastOrNull() != StudentGalleryRoute
          ) {
            if (backStack.lastOrNull() == DebateCompose)
              debateModel?.flush { backStack.openStudentGallery() }
            else backStack.openStudentGallery()
          }
        BootstrapScreen.Event.ShowMomotalk ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              backStack.lastOrNull() != Momotalk &&
              backStack.lastOrNull() !is MomotalkRoom
          ) {
            if (backStack.lastOrNull() == DebateCompose)
              debateModel?.flush { backStack.add(Momotalk) }
            else backStack.add(Momotalk)
          }
        is BootstrapScreen.Event.MomotalkAction ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              (backStack.lastOrNull() == Momotalk || backStack.lastOrNull() is MomotalkRoom)
          ) {
            when (val action = event.action) {
              MomotalkEvent.Back -> backStack.removeLastOrNull()
              is MomotalkEvent.SelectRoom -> {
                val week = momotalk.selectedWeek
                if (
                  week != null &&
                    momotalk.rooms.data
                      .orEmpty()
                      .flatMap { it.rooms }
                      .any {
                        it.roomId == action.value && it.state == "ready"
                      }
                ) {
                  momotalkModel?.event(action)
                  val route = MomotalkRoom(week, action.value)
                  if (backStack.lastOrNull() is MomotalkRoom) backStack[backStack.lastIndex] = route
                  else backStack.add(route)
                }
              }
              is MomotalkEvent.SelectWeek -> {
                if (
                  momotalk.weeks.data
                    .orEmpty()
                    .flatMap { it.weeks }
                    .any { it.weekId == action.value }
                ) {
                  momotalkModel?.event(action)
                  if (
                    action.value != momotalk.selectedWeek && backStack.lastOrNull() is MomotalkRoom
                  )
                    backStack.removeLastOrNull()
                }
              }
              else -> momotalkModel?.event(action)
            }
          }
        BootstrapScreen.Event.ShowInsights ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              session?.pendingDestination?.value == null &&
              backStack.lastOrNull() != Insights
          ) {
            if (backStack.lastOrNull() == DebateCompose)
              debateModel?.flush { backStack.add(Insights) }
            else backStack.add(Insights)
          }
        is BootstrapScreen.Event.InsightsAction ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              backStack.lastOrNull() == Insights
          ) {
            if (event.action == InsightsEvent.Back) backStack.removeLastOrNull()
            else insightsModel?.event(event.action)
          }
        is BootstrapScreen.Event.OpenDebateRequest ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              backStack.lastOrNull() == DebateRequests &&
              validDebateRequestId(event.requestId) &&
              debateHistory.items.any { it.requestId == event.requestId }
          )
            backStack.add(DebateRequestStatus(event.requestId))
        BootstrapScreen.Event.LoadMoreDebateRequests ->
          if (
            debateOnline &&
              cacheAccountId?.let(runtime::isActive) == true &&
              backStack.lastOrNull() == DebateRequests
          ) {
            historyMore = true
            historyRefresh++
          }
        BootstrapScreen.Event.RefreshDebateRequests ->
          if (
            debateOnline &&
              cacheAccountId?.let(runtime::isActive) == true &&
              backStack.lastOrNull() == DebateRequests
          ) {
            historyMore = false
            historyRefresh++
          }
        is BootstrapScreen.Event.OpenDebateResult ->
          if (
            cacheAccountId != null &&
              runtime.isActive(cacheAccountId) &&
              stackOwner == cacheAccountId &&
              debateRoute is DebateRequestStatus &&
              debateModel?.publishedRecordId(debateRoute.requestId) == event.recordId
          ) {
            val fromFollowUp = backStack.getOrNull(backStack.lastIndex - 1) is RecordDetail
            if (fromFollowUp) {
              backStack.removeLastOrNull()
              backStack.openRelatedRecord(event.recordId)
            } else {
              backStack.closeRecord()
              backStack.openRecord(event.recordId)
            }
            if (demo == null && signedIn) RecordSyncScheduler.syncNow(context)
          }
        BootstrapScreen.Event.ReauthenticateDebate ->
          debateModel?.flush {
            session?.reauthenticate {
              if (session?.beginLogin("/") == true) {
                try {
                  launcher.launch(requireNotNull(session).loginDestination)
                } catch (_: ActivityNotFoundException) {
                  session?.loginResult(
                    MobileLoginStep.Finished(MobileLoginStatus.BROWSER_UNAVAILABLE),
                  )
                }
              }
            }
          }
      }
    }
  }
}
