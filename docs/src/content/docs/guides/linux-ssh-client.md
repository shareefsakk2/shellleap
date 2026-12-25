---
title: A free SSH and SFTP client for Linux
description: A free, open-source SSH and SFTP client for Linux with saved hosts, tabs, two-pane SFTP and an encrypted vault. No account. A .deb, and an AppImage for other distributions.
---

ShellLeap is a desktop SSH and SFTP client. It is free, open source (GPL v3 or later), and has no account and no cloud sync. Your hosts and keys stay on your computer. Saved hosts, passwords and pasted keys are in a vault encrypted with a master password.

This page is for people who use `ssh` from a terminal today and want to know what ShellLeap does on Linux, how to install it, and what it doesn't do.

## Install

Every release has two Linux files. Both are for 64-bit Intel and AMD (amd64). The release has no ARM build for Linux.

| File | For |
| --- | --- |
| `shell-leap_<version>_amd64.deb` | Debian, Ubuntu and their relatives. The file to use on Ubuntu |
| `ShellLeap-<version>.AppImage` | Other distributions. [Doesn't start on Ubuntu 24.04 or later](/docs/getting-started/install/#the-appimage-on-ubuntu) |

Download either from the [releases page](https://github.com/shareefsakk2/shellleap/releases/latest).

For the `.deb`, install it with apt so it can pull in what it needs. Use the file name of the version you downloaded:

```bash
sudo apt install ./shell-leap_1.2.6_amd64.deb
```

The AppImage is for other distributions, and needs FUSE 2 (`libfuse.so.2`). Make it executable and run it:

```bash
chmod +x ShellLeap-1.2.6.AppImage
./ShellLeap-1.2.6.AppImage
```

Each file is over 90 MB because ShellLeap is an Electron app. There is no `.rpm`, Flatpak or Snap package, and the project doesn't publish a list of tested distributions.

ShellLeap never updates itself. Once a day it asks GitHub for the latest release and tells you when a newer one is out. **Download** opens the AppImage if you run the AppImage, and the `.deb` otherwise. Turn the check off in **Settings → About → Updates**. More on [Install](/docs/getting-started/install/).

## Use the SSH setup you already have

You don't have to retype your servers.

- **Import `~/.ssh/config`.** On the **Hosts** page, click **Import**. ShellLeap reads `Host`, `HostName`, `User`, `Port`, `IdentityFile`, `ProxyJump` (the first entry), `ForwardAgent` and the three forward options. Named hosts only, not `Host *`. Importing only adds hosts. See [Import from SSH config](/docs/connecting/import-ssh-config/).
- **Keep your key files where they are.** A **Private key** identity can point to a path such as `~/.ssh/id_ed25519`. The file is read each time you connect and is not copied into ShellLeap. OpenSSH, PEM and [PuTTY (`.ppk`) keys](/docs/connecting/keychain/#putty-keys) work.
- **Use your SSH agent.** An **SSH agent** identity uses the keys loaded in your running agent, found through `SSH_AUTH_SOCK`. ShellLeap never sees those keys. If the variable isn't set, the connection fails with "No SSH agent found (SSH_AUTH_SOCK is not set)".
- **Bastions.** Choose a jump host on the host, or let the import set it from `ProxyJump`. See [Jump hosts](/docs/connecting/jump-hosts/).

## What you get

- Saved hosts in groups, with search, and the command palette (<kbd>Ctrl+Shift+P</kbd>) to open one by typing a few letters. Type `user@server` to connect to a new one.
- Tabs that keep running when you switch away, split panes, and a local terminal that runs your login shell (`$SHELL`).
- A two-pane SFTP browser: your computer on one side, the server on the other. See [Transfer files with SFTP](/docs/servers/sftp/).
- Port forwarding, snippets, and host key checks that warn you when a server's key changes.
- Shortcuts that stay out of your way. ShellLeap uses <kbd>Ctrl+Shift</kbd> for most of its own, so <kbd>Ctrl+B</kbd> for tmux and <kbd>Ctrl+K</kbd> in the shell still reach the terminal. In the terminal, copy is <kbd>Ctrl+Shift+C</kbd> and paste is <kbd>Ctrl+Shift+V</kbd>. See [Keyboard shortcuts](/docs/reference/shortcuts/).

## The master password and your keyring

The first time you start, ShellLeap asks you to create a master password of at least 8 characters. It encrypts your hosts, passwords and pasted keys with AES-256-GCM, with a key derived from the password.

If you have a keyring such as GNOME Keyring or KWallet, ShellLeap remembers the master password in it, so you aren't asked at every start. If it finds none, it says so and asks for the password each time. On Linux without a keyring it doesn't store the password at all, because the fallback there isn't real protection.

There is no password reset. If you forget the master password, the vault can't be opened, so keep a [backup](/docs/reference/settings/#backup).

## Coding agents

ShellLeap also runs an MCP server on your own computer. Claude Code or another MCP client can work on your saved servers through it, with access set per agent and per server. This is off until you turn it on. It is not a guarantee against every leak: an agent with Full control can run a command that prints a file, and [How ShellLeap keeps keys from agents](/docs/agents/keys/) says what is and isn't caught. See [Connect an agent](/docs/agents/connect/) and [Use Claude Code on your servers, safely](/docs/agents/claude-code/).

## What it doesn't do

- **No sync.** Move your hosts to another computer with one encrypted backup file from **Settings → Backup**.
- **No whole-folder SFTP transfers yet.** You transfer files, not folders. The [SFTP page](/docs/servers/sftp/#move-a-whole-folder) shows a workaround.
- **No ARM build for Linux**, no `.rpm`, Flatpak or Snap.
- **No password reset** for the master password.
- If `ssh` in your terminal already does everything you need, you may not need this. ShellLeap is for when you want saved hosts, tabs, a file browser and a vault in one window.

## If something doesn't work

Check [Troubleshooting](/docs/reference/troubleshooting/), then open an [issue](https://github.com/shareefsakk2/shellleap/issues) with your distribution, how you installed ShellLeap and what you saw.
