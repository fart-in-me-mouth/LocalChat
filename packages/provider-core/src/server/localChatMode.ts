// Read once at host startup; provider policy cannot be switched by a renderer or per-turn input.
export const localChatDesktop = process.env.LOCALCHAT_DESKTOP === "1";

export const localChatVault = !!process.env.LOCALCHAT_VAULT_ROOT;

/** Set by the release smoke test: adds tools that exist only to exercise the confirm card. */
export const localChatSmoke = process.env.LOCALCHAT_SMOKE === "1";
