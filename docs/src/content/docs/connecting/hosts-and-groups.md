---
title: Hosts and groups
description: Save a server once, sort servers into groups, and open SSH or SFTP sessions from the Hosts page.
---

A host is a saved server: its address, login and settings. Open the **Hosts** page from the sidebar.

<img src="/docs/media/shellleap-hosts-groups.webp" width="1400" height="1076" decoding="async" alt="The Hosts page: a Staging group with web-01 and worker-01, then a Production group with prod-db and api-1, each marked Production. Each card shows the user and address, the saved login and SSH and SFTP buttons.">

## Add a host

1. Click **New host**.
2. Fill in the fields and click **Add host**.

| Field | What it is |
| --- | --- |
| **Name** | What the host is called in ShellLeap. |
| **Address** | Host name or IP address. |
| **Port** | SSH port. Leave it at 22 for most servers. |
| **Username** | The login on the server. |
| **Identity** | A password or key from the [Keychain](/docs/connecting/keychain/), or **None**. |
| **Group** | A group, or **No group**. |
| **Default path** | Optional. The folder SFTP opens first. |

With **Identity** set to **None**, ShellLeap asks for a password when you connect. It remembers what you type until you close the app, so splitting or reopening a tab doesn't ask again. It is never written to disk.

### Network and tunneling

- **Jump host**: reach this host through another saved host. See [Jump hosts](/docs/connecting/jump-hosts/).
- **Port forwards**: add **Local**, **Remote** or **SOCKS** forwards. See [Port forwarding](/docs/servers/port-forwarding/).

### Session

What happens when a terminal opens on this host:

- **Forward SSH agent**: lets commands on the server (git, ssh to another host) use your local keys. Only enable it for servers you trust.
- **Startup command**: typed into the shell right after login, for example `cd /var/www && tmux attach || tmux`.
- **Environment variables**: name and value pairs sent at login. The server only applies variables it allows (`AcceptEnv` in `sshd_config`). `LANG` and `LC_*` usually work.
- **Colour tag**: shown on the host card and the session tab, so production stands out.

### AI and agents

What AI features and connected agents may do with this host. See [Production servers](/docs/connecting/production-servers/).

## Open a session

Each host card has an **SSH** and an **SFTP** button. Double-click the card to open the default type. You choose the default in **Settings → Behavior → Default connection**.

The **More actions** menu on a card has **Open SSH terminal**, **Open SFTP browser**, **Edit…** and **Delete…**.

Other ways to open a host:

- the command palette, <kbd>Ctrl+Shift+P</kbd>: type part of the name and press <kbd>Enter</kbd> for the default type, or <kbd>Shift+Enter</kbd> for the other one;
- **New session** in the tab bar, <kbd>Ctrl+Shift+N</kbd>;
- the **Recent** list on the empty Sessions screen.

## Quick connect

In the command palette, type `user@server` or `user@server:2222` and press <kbd>Enter</kbd>. The host is saved so you can open it again and edit it later.

<video controls muted loop playsinline preload="none" width="1400" height="902" poster="/docs/media/shellleap-command-palette-connect-poster.webp" aria-label="Recording: Ctrl+Shift+P opens the command palette. Typing web-1 and pressing Enter opens an SSH tab that connects, and uptime runs on the server. The palette opens again, split r finds Split right: SSH terminal, and a second terminal opens beside the first, where ls /srv/app lists the files."><source src="/docs/media/shellleap-command-palette-connect.mp4" type="video/mp4"></video>

## Search

Type in **Search hosts** at the top of the page. Press <kbd>/</kbd> anywhere on the page to jump to it, and <kbd>Esc</kbd> to clear it.

## Groups

Click **New group**, give it a name and save. Choose the group in a host's **Group** field. Hover over a group heading to see **Add host** and **Delete group**.

Deleting a group does not delete its hosts. They move to **Ungrouped**.

Group names don't mark hosts as production; turn on **Production** on each host. See [Production servers](/docs/connecting/production-servers/).

## Delete a host

Choose **Delete…** in the card's menu. Open tabs for that host stay open until you close them.

## The first connection

The first time you connect to a server, ShellLeap shows its key fingerprint and asks **Trust this server?** Check that the fingerprint matches the server's, then click **Trust and connect**. The key is remembered.

If a server's key changes later, ShellLeap shows **Server key has changed** and won't connect. This happens when a server is reinstalled, but it is also what an attacker intercepting the connection would look like. If you know why the key changed, remove the old key in **Keychain → Trusted hosts** and connect again.

## Two-step logins

Servers that ask for a one-time code or extra questions work. The question is shown in the app and you answer it there.
