# Bruce

Claude Code in your WhatsApp: message it like a person, and it does the job on your computer. Mac and Windows.

## Install

Paste one line. It fetches the newest release, checks it, and starts a short setup (your computer, linking WhatsApp
with your phone, one optional switch). Nothing to download by hand.

**Mac** (in Terminal):

```
curl -fsSL https://github.com/ankitpandey2708/bruce/releases/latest/download/install.sh | bash
```

**Windows** (in PowerShell):

```
irm https://github.com/ankitpandey2708/bruce/releases/latest/download/install.ps1 | iex
```

Once installed it starts by itself at login and updates itself every hour.

## The files on a release page

You don't download these yourself; the lines above use them.

| File | What it is |
| --- | --- |
| `install.sh` | the Mac installer (the Mac line runs it) |
| `install.ps1` | the Windows installer (the Windows line runs it) |
| `bruce-<version>.tgz` | the program itself, fetched by the installers |
| `bruce-<version>.tgz.sha256` | its checksum: the installer refuses a download that doesn't match |
| `latest.json` | which version is newest, for installs and hourly updates |
| Source code (zip, tar.gz) | GitHub adds these to every release; not needed to install |
