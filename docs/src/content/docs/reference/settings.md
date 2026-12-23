---
title: Settings
description: Every tab on the Settings page and what each setting does.
---

Open **Settings** from the bottom of the sidebar. Changes are saved as you make them. **Reset to defaults** at the top puts every setting on the page back to its default; hosts and keys are not affected.

## Terminal

Changes apply to open terminals immediately.

| Setting | What it does | Default |
| --- | --- | --- |
| **Font size** | 12 to 20 px | 14 px |
| **Font family** | System monospace, Menlo, JetBrains Mono, Fira Code, Source Code Pro, IBM Plex Mono or Consolas. Must be installed on this computer. | System monospace |
| **Cursor style** | Block, Underline or Bar | Block |
| **Blinking cursor** | | On |
| **Highlight keywords** | Colour errors, warnings and IP addresses in output that has no colour of its own. Full-screen programs like vim are never changed. | On |

## SFTP

| Setting | What it does | Default |
| --- | --- | --- |
| **Show hidden files** | Files whose names start with a dot | Off |
| **Local start folder** | Where the local pane opens | Home folder |
| **Confirm before deleting** | | On |

## Connection

| Setting | What it does | Default |
| --- | --- | --- |
| **Connection timeout** | How long to wait for a server to answer, 10 to 60 seconds | 30 s |
| **Keep-alive interval** | 0 to 120 seconds. 0 turns keep-alive off. | 60 s |
| **Reconnect automatically** | After an unexpected drop, retry up to 5 times. A normal logout is not retried. | Off |
| **Save session logs** | Write each terminal session's output to a text file (colours stripped). Logs can contain secrets you type or print. | Off |
| **Log folder** | Shown when logs are on. **Choose…** picks a folder, **Use default** goes back to `Documents/ShellLeap logs`. | |

## Appearance

| Setting | What it does | Default |
| --- | --- | --- |
| **Theme** | Dark, Light or System. System follows your OS setting. | System |
| **Sidebar position** | Left or Right | Left |
| **Collapsed sidebar** | Icons only. Toggle with <kbd>Ctrl+Shift+B</kbd>, or drag the sidebar edge. | Off |

## Behavior

| Setting | What it does | Default |
| --- | --- | --- |
| **Default connection** | What Enter and double-click open for a host: SSH or SFTP | SSH |
| **Confirm before closing** | Ask before closing tabs or quitting while sessions are connected, and before ending a connection used for Edit remote | On |

## AI and agents

ShellLeap must be unlocked to change these.

**AI and agents**: **Use AI**, **Provider**, **Server URL**, **API key**, **Model** and **Test the connection**. See [Turn on AI](/docs/ai/turn-on-ai/).

**Privacy**:

- **Local models only** and **Show each request first**. See [Turn on AI](/docs/ai/turn-on-ai/#privacy-settings).
- **AI tasks**: what AI tasks may do on each server, and the fixed **This computer** row for local terminal tabs. See [AI tasks](/docs/ai/tasks/#levels-per-server).
- **Activity log**: **View** and **Export…**. See [Activity log](/docs/agents/activity-log/).

**Agents**: **Allow agents**, **Pair an agent…**, **Stop all agents**, a card per agent, and **Revoked agents**. See [Connect an agent](/docs/agents/connect/) and [Access levels](/docs/agents/access-levels/).

## Security

Locking forgets the master password in this app, closes every session and shows the unlock screen.

| Setting | What it does | Default |
| --- | --- | --- |
| **Lock now** | **Lock** button. Also <kbd>Ctrl+Shift+L</kbd>, from anywhere in the app. | |
| **Lock when idle** | Never, or after 5, 15 or 30 minutes, or 1 hour without keyboard or mouse use. Never while a session is still printing output or a transfer is running. | After 15 minutes |
| **Lock with the computer** | Lock when the computer locks its screen or goes to sleep | On |

## Backup

Move your hosts and keychain to another computer, or keep a copy. The file is encrypted with a passphrase you choose.

- **Export…** saves hosts, groups and keychain items to an encrypted `.slbackup` file. Choose a **Passphrase** of at least 8 characters. With **Include passwords and keys** on, key files on this computer are read and stored in the backup, so it also works on another computer. With it off, only names and settings are saved, and you enter passwords and keys again after importing.
- **Import…** adds hosts and keychain items from a backup. Nothing you already have is replaced.

## About

The top of the tab names ShellLeap and its licence: free and open source under GPL-3.0-or-later.

**Updates**:

- **Check for updates automatically**: once a day, ShellLeap asks GitHub for the latest release and tells you if there is a newer one. It doesn't download the new version by itself. On by default. From version 1.2.6, the check reads a small file, `latest.json`, from the latest release. GitHub counts how many times that file is downloaded, which tells us roughly how many copies are in use; nothing identifies you. Version 1.2.5 and earlier read GitHub's information about the latest release instead, and aren't counted this way.
- **Version** row: shows your version and the last check. **Check for updates** checks now. When a newer version is out, a **Download** button appears.

**Links**: **Website**, **Release notes**, **Source code** and **Report a problem**, each with an **Open** button.
