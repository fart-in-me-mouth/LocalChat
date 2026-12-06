import { msg } from "gt-react";

import { m } from "~/i18n/messages";
import { lcFetch, lcPost } from "../api";

export interface LocalChatAuthStatus {
  readonly passwordEnabled: boolean;
  readonly remoteEnabled: boolean;
  readonly vault: boolean;
}

export interface LocalChatAuthSessionItem {
  readonly sessionId: string;
  readonly subject: string;
  readonly method: string;
  readonly label: string | null;
  readonly browser: string | null;
  readonly os: string | null;
  readonly deviceType: string;
  readonly ipAddress: string | null;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly lastConnectedAt: string | null;
  readonly connected: boolean;
  readonly current: boolean;
}

export interface LocalChatAuthConfig {
  readonly passwordEnabled: boolean;
  readonly remoteEnabled: boolean;
  readonly sessionDays: number;
  readonly updatedAt: string;
  readonly listenPort: number;
  readonly listenHost: string;
  readonly configuredPort: number;
  readonly bindAllInterfaces: boolean;
  readonly currentSessionId: string;
  readonly sessions: ReadonlyArray<LocalChatAuthSessionItem>;
}

async function readJsonSafe<T>(response: Response): Promise<T | null> {
  try {
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

export async function fetchLocalChatAuthStatus(): Promise<LocalChatAuthStatus | null> {
  try {
    const response = await fetch("/api/localchat/auth/status", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) return null;
    return await readJsonSafe<LocalChatAuthStatus>(response);
  } catch {
    return null;
  }
}

export async function loginWithLocalChatPassword(
  password: string,
  rememberDevice: boolean,
): Promise<{ ok: true; expiresAt: string } | { ok: false; error: string; retryAfterSec?: number }> {
  const response = await lcPost("/api/localchat/auth/login", {
    password,
    rememberDevice,
  });
  const body = await readJsonSafe<{
    authenticated?: boolean;
    expiresAt?: string;
    error?: string;
    retryAfterSec?: number;
  }>(response);
  if (response.ok && body?.authenticated) {
    return { ok: true, expiresAt: body.expiresAt ?? "" };
  }
  return {
    ok: false,
    error: body?.error ?? m(msg("Sign-in failed (HTTP {status})."), { status: response.status }),
    ...(body?.retryAfterSec !== undefined ? { retryAfterSec: body.retryAfterSec } : {}),
  };
}

export async function fetchLocalChatAuthConfig(): Promise<LocalChatAuthConfig | null> {
  const response = await lcFetch("/api/localchat/auth/config");
  if (!response.ok) return null;
  return await readJsonSafe<LocalChatAuthConfig>(response);
}

export async function setLocalChatPassword(payload: {
  readonly currentPassword?: string;
  readonly newPassword: string;
  readonly remoteEnabled?: boolean;
  readonly sessionDays?: number;
  readonly revokeOthers?: boolean;
}): Promise<{ ok: true; revokedOthers: number } | { ok: false; error: string }> {
  const response = await lcPost("/api/localchat/auth/password", payload);
  const body = await readJsonSafe<{ ok?: boolean; revokedOthers?: number; error?: string }>(
    response,
  );
  if (response.ok && body?.ok) {
    return { ok: true, revokedOthers: body.revokedOthers ?? 0 };
  }
  return {
    ok: false,
    error:
      body?.error ??
      m(msg("Could not save password (HTTP {status})."), { status: response.status }),
  };
}

export async function updateLocalChatAuthSettings(payload: {
  readonly remoteEnabled?: boolean;
  readonly sessionDays?: number;
  readonly configuredPort?: number;
  readonly bindAllInterfaces?: boolean;
}): Promise<{ ok: true; restartRequired: boolean } | { ok: false; error: string }> {
  const response = await lcPost("/api/localchat/auth/settings", payload);
  const body = await readJsonSafe<{ ok?: boolean; restartRequired?: boolean; error?: string }>(
    response,
  );
  if (response.ok && body?.ok) {
    return { ok: true, restartRequired: body.restartRequired === true };
  }
  return {
    ok: false,
    error:
      body?.error ??
      m(msg("Could not update settings (HTTP {status})."), { status: response.status }),
  };
}

export async function disableLocalChatPassword(
  currentPassword: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const response = await lcPost("/api/localchat/auth/disable", { currentPassword });
  const body = await readJsonSafe<{ ok?: boolean; error?: string }>(response);
  if (response.ok && body?.ok) {
    return { ok: true };
  }
  return {
    ok: false,
    error:
      body?.error ??
      m(msg("Could not remove password (HTTP {status})."), { status: response.status }),
  };
}

export async function logoutLocalChat(): Promise<boolean> {
  try {
    const response = await lcPost("/api/localchat/auth/logout", {});
    return response.ok;
  } catch {
    return false;
  }
}

export async function revokeLocalChatSessions(payload: {
  readonly sessionId?: string;
  readonly allOthers?: boolean;
}): Promise<boolean> {
  try {
    const response = await lcPost("/api/localchat/auth/sessions/revoke", payload);
    return response.ok;
  } catch {
    return false;
  }
}
