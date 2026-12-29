# Bruce on Windows: checklist

Goal: one codebase that runs Bruce natively on **macOS and Windows** with the same features (no WSL, no Windows fork).
Work happens on `main`. No design or plan documents: this file is the record of what is done and what is left.

`[x]` done · `[~]` partly done · `[ ]` to do. Tasks are numbered through the whole file (ask about one by its number); the list is in the order the work is done, so the next task is the first one not done; when tasks are added or moved, the list is renumbered.

## Decisions (settled)

- tmux on Windows → **psmux** (native, installs `tmux.exe`; every tmux command Bruce uses works the same)
- launchd → **Task Scheduler** logon tasks running as the person, started through `conhost.exe --headless` (no window), with a small supervisor for keep-alive
- Keychain → **@napi-rs/keyring** on both systems (Windows Credential Manager)
- zsh scripts → **TypeScript**, one version shared by both systems; the zsh `bin/cli` hands over commands one at a time
- Reading old chats on Windows → the **WhatsApp desktop app's debugging port** (`WhatsApp.Root.exe`, port 9250, opt-in, admin registry value once); WhatsApp Web in Bruce's browser as fallback. The risk (anything local can drive WhatsApp through the port) is accepted.
- Saved passwords → **Vault on Mac** (unchanged); **Bitwarden CLI on Windows**, plus a sign-in browser Bruce drives over a private pipe (agent never sees passwords; banking sites refused)
- Chrome login copy on Windows → **not done** (Chrome's app-bound encryption; never bypassed). People sign in once inside Bruce's browser.
- No `product.json`: the code's defaults are used (name `bruce`, port 4517). The original owner's install, release and reporting links are gone, so nothing is reported anywhere.
- Mac is tested on **GitHub Actions macOS machines** (real Apple hardware). Running macOS in a virtual machine on a PC (WSM, Docker-OSX) is not used: Apple's license forbids it, and those are Intel-only.
- **REA** (github.com/morluto/rea) is used wherever it gives evidence instead of guesses: the WhatsApp Windows app, Claude Code's own formats on Windows, other agents' files.

## Feasibility checks (done 29 Dec 2026)

1. [x] psmux runs every tmux command Bruce uses, including exact-name targets (`=NAME:`), `display -p '#{session_created} #{pane_pid}'` and `send-keys`
2. [x] psmux `new-session ... -- program args` runs a program directly, arguments intact; `#{pane_pid}` is that program
3. [x] Full loop on Windows: fake WhatsApp → bridge → `channel.ts` → Claude Code inside psmux → `reply` → back to the phone
4. [x] Claude Code's start-up prompts ("Trust this folder", "Loading development channels") are answered with `send-keys`, as the keeper does
5. [x] The start-up warning `server:whatsapp · no MCP server configured` is harmless (messages are delivered)
6. [x] A Task Scheduler task running `conhost.exe --headless node …` shows no window
7. [x] `@napi-rs/keyring` saves, reads and deletes in Windows Credential Manager
8. [x] WhatsApp Windows app 2.2649: debugging port works, internal modules present, `CONNECTED`, local database holds 853 messages back to April 2026 (text is encrypted on disk; the app's own code loads it)
9. [x] whisper.cpp has official Windows builds; ffmpeg is on winget
10. [x] Vault is Apple-silicon-only (macOS 26+): cannot come to Windows

## Part 1: the core runs on Windows

### Test foundation
11. [x] `npm test` (Node's own test runner, `test/**/*.test.ts`)
12. [x] `test/loads.test.ts`: every module loads on this system
13. [x] GitHub Actions (`.github/workflows/test.yml`): Windows on every push, macOS on `main` and by hand, 10-min limit per job; first run green on both (29 Dec 2026)

### Shared OS layer (`src/platform/`)
14. [x] `processes.ts`: process table, one process's command line, who listens on a port, `isAlive`, async table — **done and tested on Windows**; callers switched: `scripts/signals.ts`, `scripts/idle-check.ts`, `scripts/browser.ts`, `src/lib/upkeep.ts`, `src/channel.ts`
15. [x] `claudeCommand` (scripts/signals.ts) skips Windows wrappers (`cmd.exe` from `claude.cmd`, PowerShell, conhost)
16. [x] `services.ts`: one job description (`ServiceJob`) written as a launchd file (macOS) or a Task Scheduler task + job file (Windows); `ensureLoaded` / `ensureUnloaded` / `stop` (pause) / `kickstart` / `isLoaded` on both. Mac files byte-for-byte as before (fixtures in `test/fixtures/launchd/`). Tested for real with Task Scheduler on Windows (no admin needed) and on the macOS CI machine
17. [x] `scripts/supervise.ts`: Windows keep-alive like launchd (always / on failure / once, throttle, output to the job log, its own lines to `services.log`)
18. [x] Callers switched: `src/bridge.ts` (people job, browser job), `scripts/browser.ts` (pause/resume/start), `scripts/features.ts` (restart after a switch); `src/lib/launchd.ts` removed
19. [x] `secrets.ts`: `readSecret` / `saveSecret` / `deleteSecret` (`security` on macOS, input on stdin so the value never shows in `ps`; `@napi-rs/keyring` on Windows); the Claude token reader (`src/lib/reactpick.ts`, `scripts/watchdog.ts`, `scripts/run-session.ts`) uses it
20. [x] `keepAwake.ts`: `caffeinate -s -w` on macOS; on Windows a hidden PowerShell holding `SetThreadExecutionState(ES_CONTINUOUS|ES_SYSTEM_REQUIRED)` until the bridge ends (tested: it ends with its owner). Windows difference: it also holds on battery (caffeinate `-s` only on AC)
21. [x] `presence.ts`: at the computer = this session on the console, not locked (no LogonUI), input within 5 min (`GetLastInputInfo`); boot time from `Win32_OperatingSystem`; `atMac` and `bootTime` in `src/lib/mac.ts` use it
22. [x] `notify.ts`: osascript / Windows toast (PowerShell app id; title and text via environment, never in the script); `notifyMac` uses it
23. [x] `bins.ts`: `findProgram` (macOS: ~/.local/bin, Homebrew, PATH; Windows: ~/.local/bin, npm, scoop, winget, Node, PATH, as .exe/.cmd/.bat), npm `.cmd` wrappers followed to the `.exe` they start (node cannot start a `.cmd` without a shell), `joinPath` with the right separator; used by `findBin`, `CLAUDE_BIN` and the child PATH, `which` and `servicePath` in setup, codex
24. [x] `device.ts`: `deviceWord()` ("Mac"/"PC"), `macosVersion()` (watchdog and problem report use it), `windowsBuild()`, `MIN_WINDOWS_BUILD` 19044 (checked by setup, task 42)
25. [x] Network check: `scutil -r` stays on macOS; on Windows a network is up and there is a default route (also sends nothing)

### Clean stop and restart (SIGTERM ends a process at once on Windows)
26. [x] Bridge self-restart after a switch: its own clean stop (`bridge.stop()`, then exit 0) instead of SIGTERM to itself; launchd or the supervisor starts it again
27. [x] Bridge `POST /stop` (token-protected, answers then stops cleanly, exit 0); tested with a real stand-in bridge
28. [x] Supervisor clean stop: a stop note beside the job file (no restart), the job asked over its stop address (the bridge: `POST /stop` with its token), up to 10 s, then whatever is left is ended; tested with Task Scheduler
29. [x] Bruce's Chrome closed so it saves its cookies: DevTools `Browser.close` (`src/platform/chrome.ts`, tested with a real Edge/Chrome) for the hidden browser, taskkill without `/F` for the sign-in window, force only after the grace time; the browser job's stop address is its DevTools port

### Session
30. [x] `scripts/run-session.ts` replaces `run-session.sh` on both systems (claude runs as its child; Windows environment rebuilt from an allow-list, the `env -i` equivalent; token from file or the secret store, refused-token set-aside, ccd, apps scan, `signin.md`; Apple-tools stand-ins Mac-only; session.conf is now read, never run as shell)
31. [x] `scripts/session-keeper.ts` replaces `session-keeper.sh` on both systems (same loop, start-up prompts, dialogs, watchdog actions, log lines; restarts the bridge through `src/platform/services.ts`; reloads by ending itself when its file changes). Both zsh scripts removed; the Mac session launchd file now runs node
32. [x] Terminal hook on Windows: Claude Code's exec form (`command` = node, `args` = `terminal-hook.ts` + event; no shell, so no Git Bash needed); macOS keeps its shell-form hook byte for byte; both forms recognised for add/remove/has. Checked with Claude Code 2.1.353: the hook ran
33. [x] psmux 3.4.0 on the Windows test machine (pinned zip, SHA-256 checked) and tmux from Homebrew on the macOS one; actions moved to checkout@v5 / setup-node@v5
34. [x] End-to-end test (`test/e2e.test.ts`): stand-in WhatsApp → bridge → keeper → tmux/psmux → run-session → stand-in Claude Code (`test/support/fake-claude.ts`: the start-up question, the channel over MCP, its reply tool) → reply on the phone; passes on Windows with psmux in ~10 s

### Paths, files, permissions
35. [x] `'/'` assumptions replaced with `src/platform/pathText.ts` (`trimSep`, `isInside`, `tilde`, `lastPart`: either separator and case-blind on Windows) in paths, product, kit-config, email, addons, claude-hooks, terminal-tab and the bridge's transcript check; the `:`-joined PATHs left are in macOS-only branches
36. [x] Permission-rule paths on Windows: Claude Code matches in POSIX form (`C:\x` is `/c/x`; documented at code.claude.com/docs/en/permissions), so rules are `~/…` under home and `//c/…` otherwise (`ruleAbs`/`rulePath` in `scripts/kit-config.ts`); on Windows every `Bash(…)` deny rule is mirrored as `PowerShell(…)`, plus the state folder written with `\`. Checked for real with Claude Code 2.1.353 and prompts off: both forms refused the read, an undenied file was read. REA was not set up, so the docs and that run settled it
37. [x] State folder private at setup (`src/platform/privateDir.ts` `makePrivate`: chmod 700 on macOS; on Windows `icacls /inheritance:r` with full access for the user's SID and SYSTEM only, whoami/icacls by their System32 path since Git's whoami shadows it); tested on a real folder. The token reader no longer re-chmods on Windows (its 0o666 means nothing there)
38. [x] `src/platform/links.ts` (`setLink`/`linkTarget`/`removeLink`): `current`/`previous` as symlinks swapped by rename on macOS, directory junctions on Windows (no admin, no Developer Mode); a real folder is never removed. config.env without a file link: a version under `versions/` reads `APP_DIR/config.env` (`configFile` in `src/lib/paths.ts`). The TS CLI (40–42, 52) uses these

### Command line (`bin/cli.ts`, `src/cli/`)
39. [x] Characterization tests (`test/cli.test.ts`): version, help, unknown command, status (not installed, default), uninstall (not installed, --yes needed), start without the yes, claude-token without a terminal, settings/on/off, logs, sandbox refusal; written as literals from the zsh code, run against zsh `bin/cli` and `bin/cli.ts` on macOS, against `cli.ts` on Windows
40. [x] `bin/cli.ts` dispatcher (`src/cli/`: ctx, core, commands, tty, install): moved commands run in TS on both systems; on macOS the rest go to zsh `bin/cli` (install/repair too, until task 60); on Windows "not on Windows yet"
41. [x] `bin/bruce.cmd` (CRLF via .gitattributes): runs this version's `cli.ts` with NODE_BIN from config.env, exit code passed through (`call exit /b %%errorlevel%%`), never re-read after node ends; setup puts a one-line shim in WindowsApps (on PATH, user-writable, never someone else's file). `bin/bruce` stays zsh: it is the macOS installer entry (Part 2 replaces it)
42. [x] Commands in TS: status, start, stop, restart, logs, link, settings, on/off, message, chats, claude-token, claude-check, version, help, uninstall, again; Windows `install`/`repair` core screens (Windows build check, psmux 3.4.0 pinned zip + SHA-256 into APP\tools when missing, Claude Code, packages via npm-cli.js, junctions, config, background Claude check, WhatsApp link, start, apps, finish). Old chats, voice notes, hourly updates said as not on Windows yet (Parts 2–3). Windows `stop` disables the tasks (they stay stopped after a restart; `start` brings them back)
43. [x] Windows setup offers `claude setup-token` (sign-ins there end within days), stored in Credential Manager via `@napi-rs/keyring` (`TOKEN_KEYCHAIN=bruce/claude-token` in config.env); `claude-token` works on Windows even while the login still answers
44. [x] Mac/PC wording: `src/lib/os-words.ts` (`pcWords`: Mac → PC, WhatsApp for Mac → for Windows, on Windows only; `forOs`: `<!-- os: mac -->`/`<!-- os: windows -->` blocks) applied to the session's rules and side rules, the Claude Code skill, the terminal hook's hint and every bridge notice (`sendSelf` raw, never an agent's quoted words); CLAUDE.template.md's Apple-only lines marked mac with Windows lines beside them; `cliPath` gives the Windows launcher's full path

### Part 1 is done when
45. [ ] On a Windows 11 PC with Node 24, Claude Code and psmux: `install` links WhatsApp, saves a token and registers the tasks. 29 Dec: install, WhatsApp link and tasks done on a real PC (twice); the token waits for the person to run `claude-token` (setup sends a WhatsApp note about it)
46. [ ] After signing out and in, Bruce answers, reacts and puts up send checks. 29 Dec: answers and reacts after sign-out and in; send checks need a chat lookup, so they wait on task 55
47. [x] Killing the bridge or the session brings it back by itself (29 Dec: bridge back in 20 s, session in about 25 s)
48. [ ] `status`/`stop`/`start`/`restart`/`logs`/`link`/`settings`/`uninstall` work; `uninstall` leaves nothing behind. 29 Dec: status, stop, start, restart, logs, settings and uninstall work; uninstall left nothing once psmux's spare server was turned off (PSMUX_NO_WARM), and twice more after that; `link` not tried yet (it needs a scan)
49. [x] CI green on both systems (run 52522277457, 29 Dec 2026): macOS with the zsh-vs-TS characterization tests and the e2e test on tmux, Windows with psmux

## Part 2: install and updates
50. [ ] One-line PowerShell installer (`irm … | iex`): Node 24, Claude Code, psmux, the package
51. [ ] Our own release location (the original owner's site is gone) and release files for Windows
52. [ ] `update`, `rollback`, `update-timer` in TypeScript; updater's `offline | newest V | newer V | skipped V` contract kept
53. [ ] Hourly update job (`<prefix>.update`, written by zsh `bin/cli`) and `src/lib/upkeep.ts` still use launchctl: move to `src/platform/services.ts`
54. [ ] Hourly update task on Windows

## Part 3: remaining features
55. [ ] Reading old chats on Windows through the WhatsApp app's debugging port (setup step writes the registry value; find the app's functions that load older messages and search with **REA**; media downloads)
56. [ ] Bruce's own browser on Windows (Chrome for Testing paths, quoted `--user-data-dir`, no login copy)
57. [ ] Bitwarden CLI + sign-in browser over a private pipe (Windows); banking refused, uses logged
58. [ ] Pinging other agents on Windows (psmux `send-keys`; Windows Terminal `wtcli` optional); agents' session folders on Windows (**REA**); switch `src/lib/terminal-tab.ts` and `src/lib/agents.ts` from `ps`/`lsof` to `src/platform/processes.ts`
59. [ ] Voice transcription on Windows (whisper.cpp Windows build + ffmpeg from winget; model download)
60. [ ] Remaining commands: `history`, `browser`, `vault`, `voice-setup`, `files`, `awake`, `open-whatsapp`; then delete zsh `bin/cli`
61. [ ] Remaining Mac-only odds and ends (Full Disk Access screens stay Mac-only; `lfg` keep-awake tool is Mac-only)

## Notes for the next session
- The WhatsApp app's debugging port is **on** on this PC (registry value under `HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments`, name `WhatsApp.Root.exe`, port 9250). Remove it with `Remove-ItemProperty` as admin if no longer wanted.
- psmux 3.4.0 is installed with scoop (`scoop uninstall psmux` removes it).
- REA is not set up yet: the person runs `npx rea-agents setup` themselves (it asks before changing Claude Code's settings).
- This PC's Claude sign-in expires around 31 Dec 2026 – 3 Jan 2027.
