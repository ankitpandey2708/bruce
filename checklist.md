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
45. [x] On a Windows 11 PC with Node 24, Claude Code and psmux: `install` links WhatsApp and registers the tasks (29 Dec, a real PC, three times). A long-lived sign-in is not asked for: when the sign-in ends, WhatsApp says to run `claude auth login`; `claude-token` stays for whoever wants one
46. [x] Killing the bridge or the session brings it back by itself (29 Dec: bridge back in 20 s, session in about 25 s)
47. [x] `status`/`stop`/`start`/`restart`/`logs`/`link`/`settings`/`uninstall` work; `uninstall` leaves nothing behind (29 Dec, a real PC; uninstall left nothing once psmux's spare server was turned off with PSMUX_NO_WARM)
48. [x] CI green on both systems (run 52522277457, 29 Dec 2026): macOS with the zsh-vs-TS characterization tests and the e2e test on tmux, Windows with psmux

## Part 2: install and updates
49. [x] One-line PowerShell installer (`irm https://github.com/ankitpandey2708/bruce/releases/latest/download/install.ps1 | iex`): Node 24 from nodejs.org if missing (SHA-256 checked), the release checked against its sha512, then setup (Claude Code: like the Mac, the person's own; setup names its installer); `bin/bruce` deleted. Tested against a stand-in site (test/pack.test.ts) and the live release (29 Dec)
50. [x] Releases: this repo (public since 29 Dec, the user's call) and its own GitHub releases; `scripts/pack.ts` builds (latest.json, .tgz + .sha256, both installers), `scripts/release.ts` publishes only from pushed main with tests green here and on GitHub. Version line restarted at 0.1.0; v0.1.0 published 29 Dec
51. [x] `update`, `rollback`, `update-timer` in TypeScript (`src/cli/update.ts`), used on Windows; the `offline | newest V | newer V | skipped V` contract kept; test/update.test.ts runs a real update, rollback and a refused release. A Mac keeps bin/cli's until zsh goes (task 60)
52. [x] `src/lib/upkeep.ts` starts the update job through `src/platform/services.ts` and runs the right command on each system; services.ts has an hourly schedule. The Mac's update job file is still written by zsh `bin/cli` until task 60
53. [x] Hourly update task on Windows (`src/lib/update-job.ts`, written by kit-config, every hour at its own minute and at sign-in). 29 Dec on a real PC: `update` 0.1.0 -> 0.1.1 from the live release, the new bridge registered the task by itself (update-timer, 2 minutes after its start), the task ran and recorded "up to date (0.1.1)". Releases are published by GitHub itself once both systems pass (test.yml release job)

## Part 3: remaining features
54. [x] Old chats on Windows, read through WhatsApp for Windows's debugging port (127.0.0.1:9250): `src/lib/history-windows.ts` loads chats, members, names and messages (older ones the way scrolling up does) and writes them as WhatsApp for Mac's ChatStorage.sqlite, so `src/lib/history.ts` answers the same on both; files come over the bridge's own link with the app's key and path. `history` (src/cli/history-win.ts) sets the value with one administrator yes and restarts WhatsApp; uninstall takes it away. On this PC: 31 chats (11 groups), 776 messages back to April, ~1 s. REA not needed so far (module names readable). WhatsApp reads only with a window, so it is opened minimized when the bridge starts and when it is needed and closed (at most every 5 minutes); setup offers old chats (the person is at the PC for Windows's yes). Used from WhatsApp on this PC, 29 Dec (the user: done)
55. [x] After signing out and in, Bruce answers, reacts and puts up send checks. 29 Dec on a real PC: answers and reacts after a Windows sign-out and in; a send check (a draft found by name in old chats, confirmed on WhatsApp) sent 1, failed 0. The send itself came after a Bruce restart, not a fresh sign-out
56. [x] Bruce's own browser on Windows: Chrome for Testing found in Playwright's AppData\Local folder (chrome-win64), says Windows to websites, its processes recognised with a quoted profile folder (`isOurChrome`), no mock keychain; Chrome's logins never copied on Windows ("copy my logins" answers how to sign in instead; the one-time ask never comes). 29 Dec on this PC: downloaded, started hidden with a spaced profile, found, closed cleanly
57. [x] Saved passwords on Windows: Batcave (github.com/ankitpandey2708/batcave, public, created 30 Dec from Vault 0.10.0 with its history, MIT; Vault kept as its `vault` remote), Vault on Mac and Windows in one codebase. Its own CHECKLIST.md has the steps; Bruce then uses Batcave on both systems Half (30 Dec): Bruce now uses Batcave on both systems (src/lib/vault.ts): its folder, command and door on each (on Windows the named pipe Batcave's door.mjs names, reached live on this PC: status from Batcave 0.1.3), its install line (install.sh / install.ps1, in a Terminal or PowerShell window he sees), "install batcave" (vault still works), Windows' own words (an administrator's approval, PowerShell), the session's shell kept off batcave and its pipe, the bank and mail refusals kept; test/batcave.test.ts. Done (30 Dec): Bruce signed in to a site through Batcave from WhatsApp on this PC, both logs showing only open, login (signed_in), see, close (Batcave's checklist 32, on Batcave 0.1.6); test/batcave.test.ts 4/4, and Bruce 0.1.15 with Batcave 0.2.0 running here.
58. [x] Your other agents on Windows: Claude Code sessions (~/.claude/sessions) and Codex conversations read as on the Mac; Codex messaged with `codex queue`, its npm wrapper started as node with Codex's script, never through a shell (`runnable`, src/platform/bins.ts); the process list from src/platform/processes.ts (no ps); Gemini CLI and Cursor's CLI known by Windows paths; Antigravity: conversations touched in the last 30 minutes count as open while an agy he runs is up (no lsof); typing into a terminal tab is not possible on Windows (no terminal there allows it) and says so. REA not needed. 29 Dec on this PC: both Claude Code sessions listed, codex queue starts
59. [x] Voice notes on Windows (`src/cli/voice-win.ts`, `voice-setup`; setup starts it in the background): whisper.cpp's own Windows build (release b5907, x64 or Arm, checked against GitHub's SHA-256) into <app>\tools\whisper, ffmpeg from winget, the same model as the Mac's checked against its SHA-256; transcription finds whisper there at once; Windows words when not ready. 29 Dec on this PC: set up in 3.7 min, a test voice note transcribed word for word in 24 s
60. [x] Every command in TypeScript on both systems; zsh `bin/cli` gone (now a 62-line POSIX launcher that finds or gets Node 24, checked, then runs bin/cli.ts). Windows half 29 Dec; Mac half 29 Dec: updates, the smaller commands (src/cli/mac.ts), setup (src/cli/install-mac.ts). GitHub's Mac (Intel) run of 0.1.13: 120 pass, 0 fail (9 skipped: Windows-only, and the end-to-end test, which needs tmux: now from the tmux project's own build)
61. [x] Mac-only odds and ends stay off Windows: Full Disk Access screens and `lfg` are Mac-only (the skill's keep-awake line has a Windows form without lfg); every rule and guide file scanned on Windows for Mac-only words (none left); the sign-in window says Alt-F4, not Cmd-Q. 29 Dec
62. [x] The last zsh script gone: `scripts/history-helper.sh` is `src/lib/history-helper.ts` (`bin/cli history-helper build | install | restart | status | uninstall | prebuild DIR`), tested on both systems. Releases carry the Mac's ready-made helper again (prebuilt/, from a `helper-<source>` pre-release GitHub's Mac builds: the helper job in .github/workflows/test.yml), so no Mac needs Apple's ~19 GB command line tools for old chats. 30 Dec: every one of the 202 committed files checked: all used; outdated comments fixed; terminal-hook.sh reads the name from package.json (no product.json)
63. [ ] The lid shut on a Windows laptop: the Mac offers lfg for that at the end of setup; Windows gets the same question, which sets "closing the lid, plugged in: do nothing" (`powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0`, no administrator), remembers what it was, and puts it back on `awake off` / "let my PC sleep" (the user's call, 30 Dec)

## Notes for the next session
- The WhatsApp app's debugging port is **on** on this PC (registry value under `HKLM:\SOFTWARE\Policies\Microsoft\Edge\WebView2\AdditionalBrowserArguments`, name `WhatsApp.Root.exe`, port 9250). Remove it with `Remove-ItemProperty` as admin if no longer wanted.
- REA is not set up yet: the person runs `npx rea-agents setup` themselves (it asks before changing Claude Code's settings).