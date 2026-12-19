export const LOGIN_TRANSITION_KEY = "shittim-records-login-transition";

// This tab-local hint can only request a greeting. The session endpoint decides the outcome.
export function hasPendingLoginTransition(): boolean {
  try {
    return sessionStorage.getItem(LOGIN_TRANSITION_KEY) === "pending";
  } catch {
    return false;
  }
}

export function setLoginTransitionPending(pending: boolean): void {
  try {
    if (pending) sessionStorage.setItem(LOGIN_TRANSITION_KEY, "pending");
    else sessionStorage.removeItem(LOGIN_TRANSITION_KEY);
  } catch {
    // Storage can be disabled independently of the session cookie.
  }
}

export function isLoginDestination(path: string): boolean {
  return (
    path === "/" ||
    path === "/insights" ||
    path === "/momotalk" ||
    path === "/admin" ||
    path === "/admin/prompts" ||
    path === "/memorial" ||
    path === "/gallery" ||
    /^\/gallery\/[A-Za-z0-9_-]{80}$/u.test(path) ||
    /^\/records\/[A-Za-z0-9_-]{43}$/.test(path)
  );
}
