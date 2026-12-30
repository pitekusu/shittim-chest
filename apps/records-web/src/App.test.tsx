import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { focusManager, QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { App } from "./App";
import { DATA_DELETION_MAILTO } from "./legalContact";
import { LOGIN_TRANSITION_KEY } from "./lib/authTransition";
import { mockMediaQuery } from "./test/mediaQuery";
import { authenticatedSession, listResponse, mockApi, response } from "./test/recordsTestUtils";
import { THEME_MEDIA_QUERY, THEME_STORAGE_KEY } from "./theme";

function installThemeColorMeta(): HTMLMetaElement {
  const themeColor = document.createElement("meta");
  themeColor.name = "theme-color";
  themeColor.content = "#f5fbff";
  document.head.append(themeColor);
  return themeColor;
}

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = "";
  document.querySelector('meta[name="theme-color"]')?.remove();
  window.history.replaceState(null, "", "/");
});

describe("App shell", () => {
  it.each([
    ["/terms", "利用規約"],
    ["/privacy-policy", "プライバシーポリシー"],
    ["/data-deletion", "データ削除の申請"],
  ])("opens public page %s without a session or API request", async (path, title) => {
    window.history.replaceState(null, "", path);
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error("API is unavailable"));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    render(<App />);
    expect(await screen.findByRole("heading", { name: title })).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
    expect(document.title).toBe(`${title} | シッテムの箱`);
    expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute(
      "href",
      `https://shittim.pitekusu.dev${path}`,
    );
  });

  it.each([
    ["/terms/index.html", "/terms", "利用規約"],
    ["/privacy-policy/index.html", "/privacy-policy", "プライバシーポリシー"],
    ["/data-deletion/index.html", "/data-deletion", "データ削除の申請"],
  ])(
    "canonicalizes public HTML alias %s without mounting session lookup",
    async (alias, path, title) => {
      window.history.replaceState(null, "", alias);
      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockRejectedValue(new Error("API is unavailable"));
      vi.stubGlobal("fetch", fetch);
      vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
      render(<App />);
      expect(await screen.findByRole("heading", { name: title })).toBeVisible();
      expect(window.location.pathname).toBe(path);
      expect(fetch).not.toHaveBeenCalled();
      expect(document.querySelector('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `https://shittim.pitekusu.dev${path}`,
      );
    },
  );

  it("opens the deletion email client without submitting a website form", async () => {
    window.history.replaceState(null, "", "/data-deletion");
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockRejectedValue(new Error("API is unavailable"));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    render(<App />);
    expect(await screen.findByRole("link", { name: "データ削除をメールで申請" })).toHaveAttribute(
      "href",
      DATA_DELETION_MAILTO,
    );
    expect(screen.getByText("本人確認後に運営が手動で削除へ対応", { exact: false })).toBeVisible();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the loading status until session lookup fails, then offers a retry", async () => {
    let rejectSession!: (reason: Error) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => {
        const { promise, reject } = Promise.withResolvers<Response>();
        rejectSession = reject;
        return promise;
      }),
    );

    render(<App />);

    expect(screen.getByRole("main")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent("議事録を開いています");
    await act(async () => rejectSession(new Error("offline")));

    expect(await screen.findByText("議事録に接続できません")).toBeVisible();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "もう一度試す" })).toBeVisible();
  });

  it("shows Memorial and groups system actions for a member viewing service status", async () => {
    window.history.replaceState(null, "", "/admin");
    const requests = mockApi();

    render(<App />);

    // The first visit also loads the admin route in a cold test worker.
    expect(
      await screen.findByRole("heading", { name: "サービス状態確認" }, { timeout: 3_000 }),
    ).toBeVisible();
    expect(screen.queryByRole("heading", { name: "ACCESS DENIED" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "サービス状態確認" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "プロンプト管理" })).toHaveLength(2);
    expect(screen.getByRole("link", { name: "メモリアルロビー" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "メモリアル" })).toBeInTheDocument();
    const system = within(screen.getByRole("region", { name: "システム" }));
    expect(system.getByRole("heading", { name: "システム" })).toBeVisible();
    expect(system.getByRole("link", { name: "サービス状態確認" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(system.getByRole("link", { name: "プロンプト管理" })).toBeVisible();
    expect(system.getByRole("button", { name: "システム構成" })).toHaveAttribute(
      "aria-haspopup",
      "dialog",
    );
    expect(requests).toEqual(["/api/v1/session?contract=admin-v1", "/api/v1/admin/status"]);
  });

  it("opens the owner-only Memorial route for an authenticated member", async () => {
    window.history.replaceState(null, "", "/memorial");
    const requests = mockApi();

    render(<App />);

    expect(await screen.findByRole("heading", { name: "メモリアルロビー" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "メモリアルロビーは未解放です" })).toBeVisible();
    expect(requests).toEqual(["/api/v1/session?contract=admin-v1", "/api/v1/memorial"]);
  });

  it("coordinates branded motion and heading focus across internal routes", async () => {
    mockApi();
    const { container } = render(<App />);

    const archiveHeading = await screen.findByRole("heading", { name: "議論の記録" });
    const initialScene = container.querySelector<HTMLElement>("[data-route-scene]");
    expect(initialScene).toHaveAttribute("data-route-motion", "idle");
    expect(initialScene?.parentElement).toHaveAttribute("data-route-kind", "archive");
    expect(
      await screen.findByRole("link", { name: /休日の過ごし方を決める.*記録を読む/ }),
    ).toHaveStyle("--route-motion-delay: 60ms");
    expect(archiveHeading).not.toHaveFocus();

    fireEvent.click(screen.getByRole("link", { name: "いろいろな記録" }));

    const insightsHeading = await screen.findByRole("heading", { name: "いろいろな記録" });
    const insightsScene = container.querySelector<HTMLElement>("[data-route-scene]");
    expect(insightsScene).not.toBe(initialScene);
    await waitFor(() => expect(insightsScene).toHaveAttribute("data-route-motion", "active"));
    expect(insightsScene?.parentElement).toHaveAttribute("data-route-kind", "insights");
    await waitFor(() => expect(insightsHeading).toHaveFocus());
    expect(screen.getByRole("region", { name: "勝利回数" })).toHaveStyle(
      "--route-motion-delay: 60ms",
    );
    expect(screen.getByRole("region", { name: "依頼回数" })).toHaveStyle(
      "--route-motion-delay: 100ms",
    );

    fireEvent.click(screen.getByRole("link", { name: "議論の記録" }));
    await waitFor(() => expect(screen.getByRole("heading", { name: "議論の記録" })).toHaveFocus());
    expect(container.querySelector("[data-route-scene]")?.parentElement).toHaveAttribute(
      "data-route-kind",
      "archive",
    );
  });

  it("keeps both theme switches synchronized without refetching session or records", async () => {
    installThemeColorMeta();
    const requests = mockApi();
    render(<App />);

    expect(await screen.findByRole("heading", { name: "議論の記録" })).toBeVisible();
    const switches = screen.getAllByRole("switch", { name: "ダークモード" });
    expect(switches).toHaveLength(2);
    expect(switches[0]).toHaveAttribute("aria-checked", "false");
    const requestsBeforeToggle = [...requests];

    fireEvent.click(switches[0]!);

    expect(switches[0]).toHaveAttribute("aria-checked", "true");
    expect(switches[1]).toHaveAttribute("aria-checked", "true");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(document.querySelector('meta[name="theme-color"]')).toHaveAttribute(
      "content",
      "#071724",
    );
    await act(async () => Promise.resolve());
    expect(requests).toEqual(requestsBeforeToggle);
  });

  it("follows OS changes only until a manual theme is stored", async () => {
    const theme = mockMediaQuery(THEME_MEDIA_QUERY, false);
    mockApi();
    render(<App />);
    await screen.findByRole("heading", { name: "議論の記録" });

    act(() => theme.change(true));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();

    fireEvent.click(screen.getAllByRole("switch", { name: "ダークモード" })[0]!);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");

    act(() => theme.change(false));
    act(() => theme.change(true));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("prefers a saved theme over the OS preference", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    mockMediaQuery(THEME_MEDIA_QUERY, true);
    mockApi();
    render(<App />);

    await screen.findByRole("heading", { name: "議論の記録" });
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getAllByRole("switch", { name: "ダークモード" })[0]).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("lets anonymous visitors choose a theme and sign in through Discord", async () => {
    const requests = mockApi({
      schemaVersion: 1,
      authenticated: false,
      isAdmin: false,
      user: null,
      csrfToken: null,
    });

    render(<App />);

    const signIn = await screen.findByRole("link", { name: "Discordでログイン" });
    expect(screen.getByRole("heading", { level: 1, name: "シッテムの箱 議事録" })).toBeVisible();
    const signature = screen.getByRole("paragraph");
    expect(signature).toHaveAttribute("lang", "en");
    expect(signature).toHaveTextContent("Shittim Chest Archive");
    expect(signIn).toHaveAttribute("href", "/api/v1/auth/discord/start?returnTo=%2F");
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(screen.queryByText("ログイン")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "利用規約" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "プライバシーポリシー" })).toHaveAttribute(
      "href",
      "/privacy-policy",
    );
    expect(screen.getByRole("link", { name: "データ削除の申請" })).toHaveAttribute(
      "href",
      "/data-deletion",
    );

    const switcher = screen.getByRole("switch", { name: "ダークモード" });
    fireEvent.click(switcher);
    expect(switcher).toHaveAttribute("aria-checked", "true");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(sessionStorage.getItem(LOGIN_TRANSITION_KEY)).toBeNull();
    expect(requests).toEqual(["/api/v1/session?contract=admin-v1"]);
  });

  it("shows only the closed cover until the login result is known", async () => {
    sessionStorage.setItem(LOGIN_TRANSITION_KEY, "pending");
    const { promise, resolve } = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => promise),
    );
    render(<App />);

    expect(screen.getByRole("heading", { name: "シッテムの箱 議事録" })).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("議事録を開いています");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByRole("main", { name: "ログインしました" })).not.toBeInTheDocument();
    await act(async () =>
      resolve(
        response({
          schemaVersion: 1,
          authenticated: false,
          isAdmin: false,
          user: null,
          csrfToken: null,
        }),
      ),
    );
    expect(await screen.findByRole("link", { name: "Discordでログイン" })).toBeVisible();
    expect(sessionStorage.getItem(LOGIN_TRANSITION_KEY)).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("does not welcome a cancelled sign-in when another session is still valid", async () => {
    sessionStorage.setItem(LOGIN_TRANSITION_KEY, "pending");
    window.history.replaceState(null, "", "/login?error=oauth_request_invalid");
    mockApi();
    render(<App />);

    expect(await screen.findByRole("article")).toBeVisible();
    expect(sessionStorage.getItem(LOGIN_TRANSITION_KEY)).toBeNull();
    expect(screen.queryByRole("heading", { name: "Welcome, Sensei." })).not.toBeInTheDocument();
  });

  it("can enter and sign out when storage for the greeting is unavailable", async () => {
    mockMediaQuery("(prefers-reduced-motion: reduce)", true);
    vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => {
      throw new DOMException("Storage disabled", "SecurityError");
    });
    mockApi();
    render(<App />);
    await screen.findByRole("article");
    fireEvent.click(screen.getAllByRole("button", { name: "ログアウト" })[0]!);
    expect(await screen.findByRole("link", { name: "Discordでログイン" })).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it(
    "fetches the initial archive during the welcome screen and reuses that page",
    { timeout: 6_000 },
    async () => {
      sessionStorage.setItem(LOGIN_TRANSITION_KEY, "pending");
      const requests = mockApi();
      const listPath = "/api/v1/records?limit=12&contract=record-followups-v1&sort=newest";
      render(<App />);

      const welcome = await screen.findByRole("main", { name: "ログインしました" });
      expect(within(welcome).getByRole("heading", { name: "Welcome, Sensei." })).toHaveAttribute(
        "lang",
        "en",
      );
      expect(await within(welcome).findByText("ログインしました")).toHaveRole("status");
      await waitFor(() =>
        expect(requests).toEqual(["/api/v1/session?contract=admin-v1", listPath]),
      );
      expect(welcome).toBeVisible();
      expect(sessionStorage.getItem(LOGIN_TRANSITION_KEY)).toBeNull();
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole("article")).toBeVisible(), { timeout: 5_000 });
      expect(requests).toEqual(["/api/v1/session?contract=admin-v1", listPath]);
    },
  );

  it("shows an initial archive error without making an automatic second request", async () => {
    mockMediaQuery("(prefers-reduced-motion: reduce)", true);
    sessionStorage.setItem(LOGIN_TRANSITION_KEY, "pending");
    let listRequests = 0;
    const requests = mockApi();
    const fetchApi = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof input === "string" && input.startsWith("/api/v1/records?")) {
          listRequests += 1;
          return listRequests === 1
            ? Promise.reject(new Error("offline"))
            : Promise.resolve(response(listResponse()));
        }
        return fetchApi(input, init);
      }),
    );

    render(<App />);

    expect(await screen.findByText("記録を読み込めませんでした")).toBeVisible();
    expect(listRequests).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "もう一度試す" }));
    expect(await screen.findByRole("article")).toBeVisible();
    expect(listRequests).toBe(2);
    expect(requests).toEqual(["/api/v1/session?contract=admin-v1"]);
  });

  it.each([
    "/insights",
    "/momotalk",
    "/memorial",
    "/admin",
    "/admin/prompts",
    "/gallery",
    `/gallery/${"a".repeat(80)}`,
  ])("returns an anonymous visitor to %s after login", async (path) => {
    window.history.replaceState(null, "", path);
    mockApi({
      schemaVersion: 1,
      authenticated: false,
      isAdmin: false,
      user: null,
      csrfToken: null,
    });

    render(<App />);

    expect(await screen.findByRole("link", { name: "Discordでログイン" })).toHaveAttribute(
      "href",
      `/api/v1/auth/discord/start?returnTo=${encodeURIComponent(path)}`,
    );
  });

  it("falls back to the archive when the requested login destination is outside the allowlist", async () => {
    window.history.replaceState({ usr: { from: "//example.invalid/" } }, "", "/login");
    mockApi({
      schemaVersion: 1,
      authenticated: false,
      isAdmin: false,
      user: null,
      csrfToken: null,
    });
    render(<App />);
    expect(await screen.findByRole("link", { name: "Discordでログイン" })).toHaveAttribute(
      "href",
      "/api/v1/auth/discord/start?returnTo=%2F",
    );
  });

  it(
    "finishes goodbye cleanup even if the session refreshes during the transition",
    { timeout: 6_000 },
    async () => {
      const requests = mockApi();
      render(<App />);

      await screen.findByRole("heading", { name: "議論の記録" });
      fireEvent.click(screen.getAllByRole("button", { name: "ログアウト" })[0]!);

      const goodbye = await screen.findByRole("main", { name: "ログアウトしました" });
      expect(within(goodbye).getByRole("heading", { name: "Goodbye, Sensei." })).toHaveAttribute(
        "lang",
        "en",
      );
      expect(await within(goodbye).findByText("ログアウトしました")).toHaveRole("status");
      expect(screen.queryByRole("article")).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Welcome, Sensei." })).not.toBeInTheDocument();
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await waitFor(() => {
        expect(
          requests.filter((path) => path === "/api/v1/session?contract=admin-v1"),
        ).toHaveLength(2);
      });
      expect(goodbye).toBeVisible();
      await waitFor(
        () => {
          expect(screen.getByRole("heading", { name: "シッテムの箱 議事録" })).toBeVisible();
        },
        { timeout: 5_000 },
      );
      expect(goodbye).not.toBeInTheDocument();
      expect(requests).toContain("/api/v1/logout");
      expect(sessionStorage).toHaveLength(0);
    },
  );

  it("discards an older session response if browser history interrupts goodbye", async () => {
    const requests = mockApi();
    render(<App />);
    await screen.findByRole("article");
    const api = fetch;
    const { promise, resolve } = Promise.withResolvers<Response>();
    let pending: AbortSignal | null | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (input !== "/api/v1/session?contract=admin-v1") return api(input, init);
        pending = init?.signal;
        return promise;
      }),
    );
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await waitFor(() => expect(pending?.aborted).toBe(false));
    fireEvent.click(screen.getAllByRole("button", { name: "ログアウト" })[0]!);
    await screen.findByRole("main", { name: "ログアウトしました" });
    expect(pending?.aborted).toBe(true);

    const visit = (path: string) => {
      window.history.pushState(null, "", path);
      fireEvent.popState(window);
    };
    visit("/privacy-policy");
    await screen.findByRole("heading", { name: "プライバシーポリシー" });
    await act(async () => resolve(response(authenticatedSession())));
    const count = requests.length;
    visit("/");
    expect(await screen.findByRole("link", { name: "Discordでログイン" })).toBeVisible();
    expect(requests).toHaveLength(count);
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
  });

  it("returns to login when a protected request reports an expired session", async () => {
    let sessionRequests = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const path =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (path === "/api/v1/session?contract=admin-v1") {
          sessionRequests += 1;
          const session =
            sessionRequests === 1
              ? authenticatedSession()
              : {
                  schemaVersion: 1,
                  authenticated: false,
                  isAdmin: false,
                  user: null,
                  csrfToken: null,
                };
          return Promise.resolve(response(session));
        }
        if (path.startsWith("/api/v1/records?")) {
          return Promise.resolve(
            response(
              {
                error: {
                  code: "AUTHENTICATION_REQUIRED",
                  message: "ログインし直してください。",
                  requestId: "request-id",
                },
              },
              401,
            ),
          );
        }
        throw new Error(`Unexpected request: ${path}`);
      }),
    );

    render(<App />);

    expect(await screen.findByRole("link", { name: "Discordでログイン" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "シッテムの箱 議事録" })).toBeVisible();
    expect(sessionRequests).toBe(2);
  });

  it("keeps the archive after a failed logout and retries without duplicate pending writes", async () => {
    mockMediaQuery("(prefers-reduced-motion: reduce)", true);
    mockApi();
    const originalFetch = fetch;
    const logoutRequests: (RequestInit | undefined)[] = [];
    const { promise: firstLogout, resolve: completeFirstLogout } =
      Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (path !== "/api/v1/logout") return originalFetch(input, init);
        logoutRequests.push(init);
        if (logoutRequests.length > 1) return originalFetch(input, init);
        return firstLogout;
      }),
    );
    render(<App />);
    await screen.findByRole("heading", { name: "議論の記録" });
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "休日" } });
    fireEvent.click(screen.getAllByRole("button", { name: "ログアウト" })[0]!);

    await waitFor(() => expect(logoutRequests).toHaveLength(1));
    const pending = screen.getAllByRole("button", { name: "ログアウト中…" });
    expect(pending.every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
    for (const button of pending) fireEvent.click(button);
    expect(logoutRequests).toHaveLength(1);
    expect(new Headers(logoutRequests[0]?.headers).get("X-CSRF-Token")).toBe("csrf-token");
    await act(async () =>
      completeFirstLogout(
        response(
          {
            error: {
              code: "INTERNAL_ERROR",
              message: "ログアウトできませんでした。",
              requestId: "request-id",
            },
          },
          500,
        ),
      ),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("ログアウトできませんでした");
    expect(screen.getByRole("heading", { name: "議論の記録" })).toBeVisible();
    expect(search).toHaveValue("休日");
    expect(screen.queryByRole("heading", { name: "Goodbye, Sensei." })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "もう一度ログアウト" }));

    expect(await screen.findByRole("heading", { name: "シッテムの箱 議事録" })).toBeVisible();
    expect(logoutRequests).toHaveLength(2);
    expect(sessionStorage).toHaveLength(0);
  });

  it("discards private caches when a tab return refresh reports an anonymous session directly", async () => {
    const requests = mockApi();
    const originalFetch = fetch;
    let sessionReads = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (path !== "/api/v1/session?contract=admin-v1") return originalFetch(input, init);
        sessionReads += 1;
        if (sessionReads === 1) return originalFetch(input, init);
        return Promise.resolve(
          response({
            schemaVersion: 1,
            authenticated: false,
            isAdmin: false,
            user: null,
            csrfToken: null,
          }),
        );
      }),
    );
    // Capture the real app client through its public cache API, without replacing its behavior.
    const cacheLookup = vi.spyOn(QueryClient.prototype, "getQueryCache");
    render(<App />);
    await screen.findByRole("heading", { name: "議論の記録" });
    const client = cacheLookup.mock.contexts.find((value) => value instanceof QueryClient);
    if (!(client instanceof QueryClient)) throw new Error("App query client was not created");
    client.setQueryData(["costs", "week"], { fixture: "private costs" });
    client.setQueryData(["admin", "prompts"], { fixture: "private configuration" });
    expect(client.getQueryCache().findAll({ queryKey: ["records"] })).toHaveLength(2);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "local-only query" } });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });

    expect(await screen.findByRole("heading", { name: "シッテムの箱 議事録" })).toBeVisible();
    expect(sessionReads).toBe(2);
    expect(client.getQueryData(["costs", "week"])).toBeUndefined();
    expect(client.getQueryData(["admin", "prompts"])).toBeUndefined();
    expect(client.getQueryCache().findAll({ queryKey: ["records"] })).toHaveLength(0);
    expect(client.getQueryData(["records-session"])).toMatchObject({ authenticated: false });
    expect(requests).not.toContain("/api/v1/logout");
  });
});
