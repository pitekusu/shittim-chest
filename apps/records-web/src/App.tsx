import {
  QueryClient,
  QueryClientProvider,
  noop,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { lazy, startTransition, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useMatch,
  useNavigate,
  useNavigationType,
} from "react-router-dom";

import { RecordsApiError } from "./api/http";
import { getSession, logout } from "./api/session";
import type { SessionResponse } from "./api/types";
import { BrandTransition } from "./components/BrandTransition";
import { ErrorPanel } from "./components/ErrorPanel";
import { Layout } from "./components/Layout";
import {
  lazyRoute,
  RouteChunkBoundary,
  RouteLoadingFallback,
} from "./components/RouteChunkBoundary";
import { SESSION_QUERY_KEY } from "./hooks/useAuthenticationRecovery";
import {
  INITIAL_ARCHIVE_FILTERS,
  RecordsArchiveProvider,
  useRecordsArchiveActions,
} from "./hooks/useRecordsArchive";
import { archiveListQuery } from "./lib/archiveListQuery";
import {
  hasPendingLoginTransition,
  isLoginDestination,
  setLoginTransitionPending,
} from "./lib/authTransition";
import { clearProtectedQueries } from "./lib/protectedQueries";
import { ARCHIVE_TITLE, setPageMetadata } from "./lib/pageMetadata";
import { routeScenePath } from "./lib/routePresentation";
import { BrandedRouteStage } from "./RouteMotion";
import { LoginPage, SessionPending } from "./routes/LoginPage";
import { NotFoundPage } from "./routes/NotFoundPage";
import authStyles from "./styles/auth.module.css";
import { useRecordsTheme, type Theme } from "./theme";

const RecordsHome = lazyRoute(() => import("./routes/RecordsHome"));
const RecordDetail = lazyRoute(() => import("./routes/RecordDetail"));
const RankingsPage = lazyRoute(() => import("./routes/RankingsPage"));
const AdminPage = lazyRoute(() => import("./routes/AdminPage"));
const AdminPromptsPage = lazyRoute(() => import("./routes/AdminPromptsPage"));
const MemorialPage = lazyRoute(() => import("./routes/MemorialPage"));
const AronaPage = lazyRoute(() => import("./routes/AronaPage"));
const MomotalkPage = lazyRoute(() => import("./routes/MomotalkPage"));
const GalleryPage = lazyRoute(() => import("./routes/GalleryPage"));
const DesignSystemPage = lazy(() => import("./routes/DesignSystemPage"));
const PublicInformationPage = lazy(() => import("./routes/PublicInformationPage"));

const anonymousSession: SessionResponse = {
  schemaVersion: 1,
  authenticated: false,
  isAdmin: false,
  user: null,
  csrfToken: null,
};

function AuthenticatedRoutes({
  session,
  onLogout,
  logoutPending,
  logoutError,
  theme,
  onThemeToggle,
}: {
  readonly session: SessionResponse & { authenticated: true };
  readonly onLogout: () => void;
  readonly logoutPending: boolean;
  readonly logoutError: string | null;
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}): React.JSX.Element {
  const client = useQueryClient();
  const location = useLocation();
  // Keep the original route mounted until the cloth hides it. Only the URL changes
  // immediately, so browser Back can interrupt the entrance at any point.
  const navigation = useNavigationType();
  const [visible, setVisible] = useState(location);
  const memorial = useMatch("/memorial") !== null;
  const closing = memorial && navigation === "PUSH" && visible.pathname !== location.pathname;
  if (!closing && visible !== location) setVisible(location);
  const covered = closing ? () => setVisible(location) : undefined;
  const [startupArchiveKey] = useState(() => (location.pathname === "/" ? location.key : null));
  const startupArchive = visible.key === startupArchiveKey && visible.pathname === "/";
  const { csrfToken } = session;
  const [login, setLogin] = useState({ csrfToken, scope: 0 });
  if (login.csrfToken !== csrfToken) {
    setLogin({ csrfToken, scope: login.scope + 1 });
  }
  useEffect(() => {
    const filter = {
      queryKey: ["gallery"],
      predicate: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[1] !== login.scope,
    };
    void client.cancelQueries(filter);
    client.removeQueries(filter);
  }, [client, login.scope]);
  const inGallery = useMatch("/gallery/:cardId?") !== null;
  useEffect(() => {
    if (!inGallery) return;
    // Overlap the first two authenticated requests with the lazy route and its controls.
    let active = true;
    void import("./lib/gallery")
      .then(({ galleryListQuery, galleryRosterQuery }) => {
        if (!active) return;
        const list = galleryListQuery(login.scope);
        const roster = galleryRosterQuery(login.scope);
        if (!client.getQueryState(list.queryKey)) void client.infiniteQuery(list).catch(noop);
        if (!client.getQueryState(roster.queryKey)) void client.query(roster).catch(noop);
      })
      .catch(noop);
    return () => {
      active = false;
    };
  }, [client, inGallery, login.scope]);
  const prefetchedArchive = useRef(false);
  useEffect(() => {
    if (!startupArchive || prefetchedArchive.current) return;
    prefetchedArchive.current = true;
    // The data request can run while the welcome screen or the route chunk is pending.
    void client.infiniteQuery(archiveListQuery(INITIAL_ARCHIVE_FILTERS, csrfToken)).catch(noop);
  }, [client, csrfToken, startupArchive]);

  const [showTransition, setShowTransition] = useState(
    () => isLoginDestination(location.pathname) && hasPendingLoginTransition(),
  );

  const routes = (at: typeof location) => (
    <Routes location={at}>
      <Route
        path="/"
        element={<RecordsHome csrfToken={csrfToken} startupArchive={startupArchive} />}
      />
      <Route path="/records/:recordId" element={<RecordDetail />} />
      <Route path="/insights" element={<RankingsPage />} />
      <Route path="/momotalk" element={<MomotalkPage />} />
      <Route path="/gallery/:cardId?" element={<GalleryPage scope={login.scope} />} />
      <Route
        path="/memorial"
        element={
          <MemorialPage
            csrfToken={session.csrfToken}
            requester={session.user}
            onCovered={covered}
          />
        }
      />
      <Route path="/admin" element={<AdminPage csrfToken={session.csrfToken} />} />
      <Route
        path="/admin/prompts"
        element={
          <AdminPromptsPage isAdmin={session.isAdmin === true} csrfToken={session.csrfToken} />
        }
      />
      <Route path="/login" element={<Navigate to="/" replace />} />
      <Route path="*" element={<NotFoundPage />} />
    </Routes>
  );

  if (showTransition && isLoginDestination(location.pathname)) {
    return (
      <>
        <BrandTransition action="login" onComplete={() => setShowTransition(false)} />
        <RouteChunkBoundary prepare>{routes(location)}</RouteChunkBoundary>
      </>
    );
  }

  const layout = (
    <Layout
      key={login.scope}
      csrfToken={csrfToken}
      displayName={session.user.displayName}
      avatar={session.user.avatar}
      onLogout={onLogout}
      logoutPending={logoutPending}
      logoutError={logoutError}
      theme={theme}
      onThemeToggle={onThemeToggle}
    >
      <BrandedRouteStage>
        {(!memorial || closing) && (
          <RouteChunkBoundary key={routeScenePath(visible.pathname)}>
            <Suspense fallback={<RouteLoadingFallback pathname={visible.pathname} />}>
              {routes(visible)}
            </Suspense>
          </RouteChunkBoundary>
        )}
      </BrandedRouteStage>
      <Suspense fallback={closing ? null : <RouteLoadingFallback />}>
        {memorial && <RouteChunkBoundary onError={covered}>{routes(location)}</RouteChunkBoundary>}
      </Suspense>
    </Layout>
  );
  return (
    <Routes location={visible}>
      <Route path="*" element={layout} />
    </Routes>
  );
}

function ApplicationRoutes({
  theme,
  onThemeToggle,
}: {
  readonly theme: Theme;
  readonly onThemeToggle: () => void;
}): React.JSX.Element {
  const client = useQueryClient();
  const session = useQuery({
    queryKey: SESSION_QUERY_KEY,
    queryFn: ({ signal }) => getSession(signal),
  });
  const { reset: resetArchive } = useRecordsArchiveActions();
  useEffect(() => {
    if (session.isSuccess) setLoginTransitionPending(false);
  }, [session.isSuccess]);
  useEffect(() => {
    if (session.data?.authenticated === false) {
      clearProtectedQueries(client);
      resetArchive();
    }
  }, [client, session.data?.authenticated, resetArchive]);
  const location = useLocation();
  useEffect(() => {
    if (!/^\/records\/[A-Za-z0-9_-]{43}$/.test(location.pathname)) setPageMetadata();
    if (routeScenePath(location.pathname) === "/gallery") {
      document.title = `生徒図鑑 | ${ARCHIVE_TITLE}`;
    }
  }, [location.pathname]);
  const navigate = useNavigate();
  const [showLogoutTransition, setShowLogoutTransition] = useState(false);
  const logoutMutation = useMutation({
    mutationFn: (csrfToken: string) => logout(csrfToken),
    onSuccess: () => {
      // Browser history can leave the goodbye screen before its timer completes.
      void client.cancelQueries({ queryKey: SESSION_QUERY_KEY, exact: true });
      client.setQueryData(SESSION_QUERY_KEY, anonymousSession);
      clearProtectedQueries(client);
      resetArchive();
      setLoginTransitionPending(false);
      setShowLogoutTransition(true);
    },
  });
  const finishLogoutTransition = useCallback(() => {
    client.clear();
    client.setQueryData(SESSION_QUERY_KEY, anonymousSession);
    startTransition(() => {
      setShowLogoutTransition(false);
      void navigate("/login", { replace: true });
    });
  }, [client, navigate]);

  if (showLogoutTransition) {
    return <BrandTransition action="logout" onComplete={finishLogoutTransition} />;
  }
  if (session.isPending) return <SessionPending />;
  if (session.isError) {
    const error = session.error instanceof RecordsApiError ? session.error : undefined;
    return (
      <main className={authStyles.errorShell}>
        <ErrorPanel
          title="議事録に接続できません"
          message={error?.message ?? "しばらくしてから、もう一度お試しください。"}
          requestId={error?.requestId}
          onRetry={() => void session.refetch()}
        />
      </main>
    );
  }
  if (!session.data.authenticated) {
    if (location.pathname !== "/login") {
      return <Navigate to="/login" state={{ from: location.pathname }} replace />;
    }
    return (
      <Routes>
        <Route
          path="/login"
          element={<LoginPage session={session.data} theme={theme} onThemeToggle={onThemeToggle} />}
        />
      </Routes>
    );
  }

  const authenticatedSession = session.data;
  return (
    <AuthenticatedRoutes
      session={authenticatedSession}
      onLogout={() => {
        if (!logoutMutation.isPending) logoutMutation.mutate(authenticatedSession.csrfToken);
      }}
      logoutPending={logoutMutation.isPending}
      logoutError={
        logoutMutation.isError
          ? "ログアウトできませんでした。通信状態を確認して、もう一度お試しください。"
          : null
      }
      theme={theme}
      onThemeToggle={onThemeToggle}
    />
  );
}

function DesignSystemAlias() {
  const { hash } = useLocation();
  return <Navigate to={{ pathname: "/design-system", hash }} replace />;
}

export function App(): React.JSX.Element {
  const { theme, toggleTheme } = useRecordsTheme();
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
      }),
  );

  return (
    <QueryClientProvider client={client}>
      <RecordsArchiveProvider>
        <BrowserRouter>
          <Routes>
            <Route
              path="/arona"
              element={
                <RouteChunkBoundary>
                  <Suspense fallback={<RouteLoadingFallback />}>
                    <AronaPage />
                  </Suspense>
                </RouteChunkBoundary>
              }
            />
            <Route path="/design-system/index.html" element={<DesignSystemAlias />} />
            <Route
              path="/design-system"
              element={
                <RouteChunkBoundary>
                  <Suspense fallback={<RouteLoadingFallback />}>
                    <DesignSystemPage theme={theme} onThemeToggle={toggleTheme} />
                  </Suspense>
                </RouteChunkBoundary>
              }
            />
            <Route path="/terms/index.html" element={<Navigate to="/terms" replace />} />
            <Route
              path="/terms"
              element={
                <Suspense fallback={<RouteLoadingFallback />}>
                  <PublicInformationPage page="terms" theme={theme} onThemeToggle={toggleTheme} />
                </Suspense>
              }
            />
            <Route
              path="/privacy-policy/index.html"
              element={<Navigate to="/privacy-policy" replace />}
            />
            <Route
              path="/data-deletion/index.html"
              element={<Navigate to="/data-deletion" replace />}
            />
            <Route
              path="/privacy-policy"
              element={
                <Suspense fallback={<RouteLoadingFallback />}>
                  <PublicInformationPage page="privacy" theme={theme} onThemeToggle={toggleTheme} />
                </Suspense>
              }
            />
            <Route
              path="/data-deletion"
              element={
                <Suspense fallback={<RouteLoadingFallback />}>
                  <PublicInformationPage
                    page="deletion"
                    theme={theme}
                    onThemeToggle={toggleTheme}
                  />
                </Suspense>
              }
            />
            <Route
              path="*"
              element={<ApplicationRoutes theme={theme} onThemeToggle={toggleTheme} />}
            />
          </Routes>
        </BrowserRouter>
      </RecordsArchiveProvider>
    </QueryClientProvider>
  );
}
