// Read once at host startup; provider policy cannot be switched by a renderer or per-turn input.
export const localChatDesktop = process.env.LOCALCHAT_DESKTOP === "1";

export const localChatVault = !!process.env.LOCALCHAT_VAULT_ROOT;
