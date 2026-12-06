# Local Chat

A single-user desktop chat app for Windows, built on the [T3 Code](https://github.com/pingdotgg/t3code) Electron client, React renderer and local server. **Unofficial: not affiliated with T3 Tools, OpenAI, Anthropic or Google.** This fork starts in chat, not a repository. The chat database is local; prompts still go to the provider you select. No accounts or paid access come with the download.

## Run the Windows portable build

1. Extract the **entire** LocalChat-x64 ZIP into a folder you own. Do not run the EXE from inside the ZIP.
2. Open **Local Chat.exe**. No Node, Git or terminal is needed to run the portable app. The build is unsigned; verify its SHA-256 against the checksum you received from the distributor.
3. Open **Settings → Models & accounts**. Sign in to the accounts you have, then pick a model from the model menu in the message box. You can switch models at any point in a chat; the conversation carries over. A subscription may need its vendor's runtime installed and signed in first.

| Connection | What to do                                                                                                                                                                                                                                                                                   |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT    | Install OpenAI Codex and sign in to the ChatGPT account you intend to use through Codex. Reopen or refresh the connection, select the ChatGPT instance and a model it reports.                                                                                                               |
| Claude     | Install the official Claude Code runtime, complete its own sign-in, then refresh the Claude connection. Expired sign-in must be renewed with the vendor.                                                                                                                                     |
| Gemini     | In Settings → Models & accounts → Gemini, choose **Install Antigravity**, then complete Google sign-in and refresh. Only Gemini models advertised by that connection are eligible.                                                                                                           |
| Custom ACP | Add a registry agent or a trusted local executable under Models & accounts. Give each account a distinct instance name; enter the executable path and arguments separately. It must speak ACP over standard input/output. A website URL or arbitrary REST endpoint is not an ACP executable. |

Never paste access tokens into a conversation. Closing a local chat or removing a memory cannot erase vendor records. Custom agents are programs running as your OS user, **not** a security sandbox.

## Profile, privacy and recovery

The chat app owns `~/.local-chat/`: `userdata/statev2.sqlite` (chat and library migrations, currently 137), `desktop/` (Electron profile), and `work/` (working directory for the local server). Override with `LOCALCHAT_PROFILE` **before** launch to start a separate profile. It does not use an existing T3 app database. To back up, quit the app, then copy the full profile privately. It can contain chat history and credentials. **Never share this directory.** Provider runtimes may also use their own account directories.

## Using the app

- **New chat / model menu.** The message box holds the model menu (every model your signed-in accounts offer), the **+** menu (add photos and files, reuse a library file, temporary chat, start in a project) and send/stop.
- **Regenerate and edit.** The row under the latest reply has copy, _Branch in new chat_ and _Regenerate response_ (re-asks with the currently selected model and replaces the reply). Hover your own message for _Edit message_.
- **Memory and custom instructions.** _Settings → Personalization_ holds custom instructions, the _Reference saved memories_ and _Reference chat history_ switches, and the list of saved memories (add, edit, forget). Memory belongs to this app and is shared by all models; it does not import a vendor account's memories.
- **Projects.** Create projects from the sidebar or _Library_. Move a chat with its **…** menu → _Move to project_. A project's instructions and sources apply to chats inside it from the next message on. _Project-only memory_ keeps a project's chats separate from global memory and works with Claude and ChatGPT (Codex) models; tools that reach the internet are off inside it.
- **Temporary chat.** Toggle it top-right on a new chat: not saved to history, not used for memory.
- **Search, pin, archive.** Search from the sidebar header; pin, rename, archive or delete from a chat's **…** menu. _Settings → Data controls_ lists archived chats and exports a chat as Markdown.

Ordinary and archived conversations are **not encrypted by this app**. On Windows, use **Alt → File → Open encrypted workspace** (Ctrl+Shift+L) or the **Open encrypted workspace.cmd** launcher. It checks an existing dedicated BitLocker VHD/VHDX (fully encrypted, protection on, manually unlocked, auto-unlock off). It refuses ordinary folders and the system drive. It runs a separate profile, including its database, files, browser, temporary directories and private Claude home, on that volume (sign in separately inside it) and requests a non-forced Windows lock after exit. If Windows cannot confirm the lock, you must lock or detach it yourself. If a crash leaves an active-session warning, first confirm all private app/server processes are closed, manually lock and unlock the correct volume, then remove only its stale `LocalChatVault/active.lease` before reopening. Keep the recovery key privately, never alongside a shared download. No volume is created or reformatted. For an existing conversation, open it and choose **Alt → File → Lock current conversation…**. Its visible messages, reply attribution and owned files are copied onto the verified volume without transplanting vendor sessions or tools. The original stays available until the private import is verified, the vault closes, Windows confirms the volume locked, and you explicitly choose **Delete ordinary copy**. Unchanged copies of prior backups, existing sibling branches and separately saved memories are not retroactively encrypted. If an original changes during the transfer or a surviving fork still depends on it, both copies are kept. The transfer accepts up to 2,000 visible messages and 64 MiB; unsupported or redacted content is refused rather than silently lost. Deletion compacts the ordinary chat database and clears the local browser’s offline query cache, keeping its normal drafts and pairing cookie. Vendor-side retention and OS-level artifacts such as a pagefile are outside its guarantee. This option needs verification on a host with a suitable volume before relying on it for sensitive information.

## Build from source

Use Node **26.13.1**, pnpm **12.14.0** and Git. From the directory containing this README:

```sh
pnpm --filter @t3tools/oxlint-plugin-t3code... --filter @t3tools/desktop... --filter @t3tools/web... --filter t3... --filter @t3tools/scripts... --filter @t3tools/monorepo install --frozen-lockfile
pnpm run chat:build
pnpm run chat:start
```

`pnpm run chat:smoke` launches Electron against an isolated test profile. `pnpm run chat:handoff` uses four named local ACP fixture instances through the real chat send path (no vendor account). To test a packaged build, set `LOCALCHAT_EXE` to its EXE before either command. Set `LOCALCHAT_LIVE=1` only if you intend the smoke test to use the selected signed-in ChatGPT account. It makes a real request.

After building, `pnpm run chat:package` on Windows creates a portable folder **and** ZIP in `release/`. Send that ZIP to another Windows x64 user. They sign in to their own providers. Packaging does not read your profile. macOS and Linux can use the source launch command; portable packaging and verification here target Windows x64.

## Share the source on GitHub or another Git host

From a clean, committed checkout, run `pnpm run chat:share` to create the source ZIP and SHA-256 checksum in `release/`. Use the source-only ZIP when starting a **new empty repository**: extract it, open a terminal in the extracted source directory, then:

```sh
git init -b main
git add .
git commit -m "Import Local Chat"
git remote add origin YOUR_EMPTY_REPOSITORY_URL
git push -u origin main
```

Alternatively create your own fork of pingdotgg/t3code and push the `local-chat` branch to **your fork**. Do not push to `upstream`. Keep build artifacts in release downloads, not Git; never include credentials, chat databases, local logs or vendor profiles. Source is MIT. Preserve LICENSE, TRADEMARK.md and third-party-licenses. Upstream base: `5f01bfe0bdb614d9cb777d53b650d8fe517c7801`.

## Try a handoff

Select ChatGPT and tell it a made-up test fact. Switch the **same chat** to Claude and correct that fact. Select Gemini and ask for the corrected version, then switch back. The provider picker selects the next send; it does not translate a vendor login or import the vendor website's history. For a retrieval check, save a made-up project source, enable project-only mode, and try asking about it both inside and outside that project. For the inside test select tool-free Claude; switch to an ordinary chat and ask for the same fact without repeating it. A non-Claude connection in the private project should refuse to send, not silently change providers. Use synthetic facts, not personal secrets, while evaluating isolation.

For test coverage, performance measurements and limits, see [verification notes](docs/local-chat-verification.md).
