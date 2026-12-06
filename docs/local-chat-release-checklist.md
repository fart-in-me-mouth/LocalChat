# Local Chat release checklist

The Windows release is unsigned. Verify the ZIP against the accompanying SHA-256 before extracting. The portable ZIP is for people who want to run the app; the source ZIP is for Git or development. Neither should contain your app profile, provider login, or chat database.

## Evidence for this release

- The packaged executable was extracted to a new path containing spaces and exercised with four named ACP subprocesses. The recorded requests, SQLite projections, exports, and desktop UI were checked across provider switches and restart. A separate signed-in Codex smoke streamed a real ChatGPT reply.
- All 12 Chromium settings checks passed: account creation, duplicate-account names, custom executable configuration, explicit auth consent, handling unavailable instances, updating just one instance, and confirmed removal. The tests expect the local **ChatGPT** display name and the internal **codex** driver ID. All 33 selected provider settings/instance unit checks passed.
- Handoff budgets, runtime recovery and provider-session management: 103 checks passed. The dedicated private project send-boundary test also passed. For the wider suite's inherited failures, privacy limits, OS coverage, and measured performance, see [verification notes](local-chat-verification.md).
- Four native vault-lifecycle checks and the separate Electron transfer check passed using a simulated mount. The test included wrong or missing confirmations, exact text and attachment bytes, preservation of unrelated data, and an ordinary-profile plaintext check. **These tests do not demonstrate BitLocker encryption.**

## Quick rerun

After the frozen install and build in the [README](../README.md), use `pnpm run chat:handoff`, `pnpm run chat:private-transfer`, and `node --test apps/desktop/scripts/local-chat-vault.test.cjs`. In PowerShell set `$env:LOCALCHAT_EXE` to the full extracted EXE path to test the portable release with `chat:handoff` or `chat:smoke`. Use `$env:LOCALCHAT_LIVE='1'` with `chat:smoke` only if you intend a real vendor request. Fixture tests use synthetic chats, not your history.

## Checks that still need a person

1. In **Providers**, refresh Claude after renewing the Claude Code sign-in. For Gemini, use its managed Antigravity installation, complete Google sign-in, then refresh. Select a model actually offered by each account. A successful refresh is not the same as a streamed answer.
2. In a single ordinary chat, tell ChatGPT a made-up fact, correct it through Claude, ask Gemini for the current value, ask your custom ACP agent a follow-up, then return to ChatGPT. Check the label on every reply. Reopen the app and confirm the same thread survives.
3. Put different made-up sources in project-only projects A and B. Ask the same question in A, in B, and in an ordinary chat **without putting the markers in your prompts**. Check the citations as well as the answer. Project-only mode accepts Claude and ChatGPT (Codex), whose own memory, search and tools a policy test proves off. Any other agent must refuse the send instead of falling back.
4. Only on an existing, dedicated, backed-up BitLocker VHDX for which you hold the recovery key: start with a synthetic ordinary chat and an attachment. Use **Alt → File → Lock current conversation…**. Confirm the private copy and its file. Close the vault and verify in Windows that the volume is locked before choosing whether to delete the ordinary copy. Unlock it again yourself and reopen the private copy. Do not use sensitive data for this acceptance test.
