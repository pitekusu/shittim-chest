import sessionResponseValidator from "../generated/session-response-validator.mjs";
import { parseErrorResponse, RecordsApiError, requestJson } from "./http";
import type { SessionResponse } from "./types";

function isSessionResponse(value: unknown): value is SessionResponse {
  return sessionResponseValidator(value);
}

export async function getSession(signal?: AbortSignal): Promise<SessionResponse> {
  return requestJson("/api/v1/session?contract=admin-v1", isSessionResponse, { signal });
}

export async function getDiscordProfile(csrfToken: string, signal: AbortSignal) {
  const session = await requestJson("/api/v1/session?contract=account-v1", isSessionResponse, {
    signal,
    cache: "no-store",
  });
  // Another tab may have changed the login since this screen was opened.
  if (!session.authenticated || session.csrfToken !== csrfToken) {
    throw new RecordsApiError(
      401,
      "AUTHENTICATION_REQUIRED",
      "ログイン状態が変わりました。",
      "local-validation",
    );
  }
  if (
    !session.discordProfile ||
    !Number.isFinite(Date.parse(session.discordProfile.guildVerifiedAt))
  ) {
    throw new RecordsApiError(
      200,
      "INVALID_API_RESPONSE",
      "ユーザー情報を確認できませんでした。",
      "local-validation",
    );
  }
  return session.discordProfile;
}

export async function logout(csrfToken: string): Promise<void> {
  const response = await fetch("/api/v1/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: { Accept: "application/json", "X-CSRF-Token": csrfToken },
  });
  if (response.status === 204) {
    return;
  }
  const error = parseErrorResponse(await response.json());
  if (error !== null) {
    throw new RecordsApiError(
      response.status,
      error.error.code,
      error.error.message,
      error.error.requestId,
    );
  }
  throw new RecordsApiError(
    response.status,
    "LOGOUT_FAILED",
    "ログアウトできませんでした。",
    "local-validation",
  );
}
