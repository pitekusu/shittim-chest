import {
  QueryClient,
  QueryClientProvider,
  noop,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";

import { RecordsApiError } from "./api/http";
import { getSession, logout } from "./api/session";
import type { SessionResponse } from "./api/types";
import { BrandMark } from "./components/Brand";
import { BrandTransition } from "./components/BrandTransition";
import { ErrorPanel } from "./components/ErrorPanel";
import { Layout } from "./components/Layout";
import { RouteChunkBoundary, RouteLoadingFallback } from "./components/RouteChunkBoundary";
import { SESSION_QUERY_KEY } from "./hooks/useAuthenticationRecovery";
import {
  INITIAL_ARCHIVE_FILTERS,
  RecordsArchiveProvider,
  useRecordsArchiveActions,
} from "./hooks/useRecordsArchive";
import { archiveListQuery } from "./lib/archiveListQuery";
import { LOGIN_TRANSITION_KEY } from "./lib/authTransition";
import { clearProtectedQueries } from "./lib/protectedQueries";
import { setPageMetadata } from "./lib/pageMetadata";
import { routeScenePath } from "./lib/routePresentation";
import { BrandedRouteStage } from "./RouteMotion";
import { LoginPage } from "./routes/LoginPage";
import { NotFoundPage } from "./routes/NotFoundPage";
import authStyles from "./styles/auth.module.css";
import { useRecordsTheme, type Theme } from "./theme";

const RecordsHome = lazy(() => import("./routes/RecordsHome"));
const RecordDetail = lazy(() => import("./routes/RecordDetail"));
const RankingsPage = lazy(() => import("./routes/RankingsPage"));
const AdminPage = lazy(() => import("./routes/AdminPage"));
const AdminPromptsPage = lazy(() => import("./routes/AdminPromptsPage"));
const MemorialPage = lazy(() => import("./routes/MemorialPage"));
const MomotalkPage = lazy(() => import("./routes/MomotalkPage"));
const GalleryPage = lazy(() => import("./routes/GalleryPage"));
const PublicInformationPage = lazy(() => import("./routes/PublicInformationPage"));

function LoadingScreen(): React.JSX.Element {
  return (
    <main className={authStyles.loadingScreen} aria-busy="true">
      <div className={authStyles.loadingEmblem} aria-hidden="true">
        <BrandMark />
      </div>
      <div className={authStyles.loadingStatus}>
        <span className={authStyles.loadingLabel} lang="en" aria-hidden="true">
          NOW LOADING
        </span>
        <h1 className={authStyles.loadingMessage}>
          <output>記録庫を開いています</output>
        </h1>
        <span className={authStyles.loadingTrack} aria-hidden="true">
          <span />
        </span>
      </div>
    </main>
  );
}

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
  const [startupArchiveKey] = useState(() => (location.pathname === "/" ? location.key : null));
  const startupArchive = location.key === startupArchiveKey && location.pathname === "/";
  const { csrfToken } = session;
  const [gallerySession, setGallerySession] = useState({ csrfToken, scope: 0 });
  if (gallerySession.csrfToken !== csrfToken) {
    setGallerySession({ csrfToken, scope: gallerySession.scope + 1 });
  }
  useEffect(() => {
    const filter = {
      queryKey: ["gallery"],
      predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
        queryKey[1] !== gallerySession.scope,
    };
    void client.cancelQueries(filter);
    client.removeQueries(filter);
  }, [client, gallerySession.scope]);
  const prefetchedArchive = useRef(false);
  useEffect(() => {
    if (!startupArchive || prefetchedArchive.current) return;
    prefetchedArchive.current = true;
    // The data request can run while the welcome screen or the route chunk is pending.
    void client.infiniteQuery(archiveListQuery(INITIAL_ARCHIVE_FILTERS, csrfToken)).catch(noop);
  }, [client, csrfToken, startupArchive]);

  const [showTransition, setShowTransition] = useState(
    () => sessionStorage.getItem(LOGIN_TRANSITION_KEY) === "pending",
  );
  const finishLoginTransition = useCallback(() => {
    sessionStorage.removeItem(LOGIN_TRANSITION_KEY);
    setShowTransition(false);
  }, []);

  if (showTransition) {
    return (
      <BrandTransition
        accessibleName="ログインしました"
        message="WELCOME, SENSEI."
        onComplete={finishLoginTransition}
      />
    );
  }

  return (
    <Layout
      displayName={session.user.displayName}
      avatar={session.user.avatar}
      onLogout={onLogout}
      logoutPending={logoutPending}
      logoutError={logoutError}
      theme={theme}
      onThemeToggle={onThemeToggle}
    >
      <BrandedRouteStage>
        <RouteChunkBoundary key={routeScenePath(location.pathname)}>
          <Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
              <Route
                path="/"
                element={<RecordsHome csrfToken={csrfToken} startupArchive={startupArchive} />}
              />
              <Route path="/records/:recordId" element={<RecordDetail />} />
              <Route path="/insights" element={<RankingsPage />} />
              <Route path="/momotalk" element={<MomotalkPage />} />
              <Route
                path="/gallery/:cardId?"
                element={<GalleryPage key={gallerySession.scope} scope={gallerySession.scope} />}
              />
              <Route
                path="/memorial"
                element={<MemorialPage csrfToken={session.csrfToken} requester={session.user} />}
              />
              <Route path="/admin" element={<AdminPage csrfToken={session.csrfToken} />} />
              <Route
                path="/admin/prompts"
                element={
                  <AdminPromptsPage
                    isAdmin={session.isAdmin === true}
                    csrfToken={session.csrfToken}
                  />
                }
              />
              <Route path="/login" element={<Navigate to="/" replace />} />
              <Route path="*" element={<NotFoundPage />} />
            </Routes>
          </Suspense>
        </RouteChunkBoundary>
      </BrandedRouteStage>
    </Layout>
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
    if (session.data?.authenticated === false) {
      clearProtectedQueries(client);
      resetArchive();
    }
  }, [client, session.data?.authenticated, resetArchive]);
  const location = useLocation();
  useEffect(() => {
    if (!/^\/records\/[A-Za-z0-9_-]{43}$/.test(location.pathname)) setPageMetadata();
    if (routeScenePath(location.pathname) === "/gallery") {
      document.title = "生徒図鑑 | シッテムの箱 議事録閲覧システム";
    }
  }, [location.pathname]);
  const navigate = useNavigate();
  const [showLogoutTransition, setShowLogoutTransition] = useState(false);
  const logoutMutation = useMutation({
    mutationFn: (csrfToken: string) => logout(csrfToken),
    onSuccess: () => {
      clearProtectedQueries(client);
      resetArchive();
      sessionStorage.removeItem(LOGIN_TRANSITION_KEY);
      setShowLogoutTransition(true);
    },
  });
  const finishLogoutTransition = useCallback(() => {
    client.clear();
    client.setQueryData<SessionResponse>(SESSION_QUERY_KEY, {
      schemaVersion: 1,
      authenticated: false,
      isAdmin: false,
      user: null,
      csrfToken: null,
    });
    setShowLogoutTransition(false);
    void navigate("/login", { replace: true });
  }, [client, navigate]);

  if (showLogoutTransition) {
    return (
      <BrandTransition
        accessibleName="ログオフしました"
        message="GOODBYE, SENSEI."
        onComplete={finishLogoutTransition}
      />
    );
  }
  if (session.isPending) return <LoadingScreen />;
  if (session.isError) {
    const error = session.error instanceof RecordsApiError ? session.error : undefined;
    return (
      <main className={authStyles.errorShell}>
        <ErrorPanel
          title="記録庫へ接続できません"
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
