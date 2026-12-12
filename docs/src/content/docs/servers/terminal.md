---
title: Terminal
description: Tabs, split panes, the local terminal, snippets, typing in two panes at once, and the command palette.
---

Every SSH, SFTP and local session opens as a tab on the **Sessions** page. Sessions keep running when you switch tabs or go to another page.

## Tabs

- **New session** (the **+** button, or <kbd>Ctrl+Shift+N</kbd>) opens a picker. Choose a host, then **Open SSH terminal** or **Open SFTP browser**, or choose **Local terminal**.
- Drag tabs to reorder them.
- <kbd>Ctrl+Tab</kbd> and <kbd>Ctrl+Shift+Tab</kbd>, or <kbd>Ctrl+PageDown</kbd> and <kbd>Ctrl+PageUp</kbd>, move to the next or previous tab.
- <kbd>Ctrl+1</kbd> to <kbd>Ctrl+8</kbd> go to that tab. <kbd>Ctrl+9</kbd> goes to the last tab.
- <kbd>Ctrl+Shift+W</kbd> closes the tab. <kbd>Ctrl+Shift+T</kbd> reopens the last closed tab.
- **All tabs** in the tab bar lists every open tab.

Right-click a tab for more:

| Item | What it does |
| --- | --- |
| **Reconnect** | Shown when the session dropped. |
| **Rename…** | Give the tab your own name. |
| **Pin tab** / **Unpin tab** | Keep the tab in place. |
| **Duplicate** | Open another tab on the same host. |
| **Open as SFTP** / **Open as SSH** | Open the same host the other way. |
| **Split right**, **Split down** | See [Split panes](#split-panes). |
| **Close**, **Close others**, **Close to the left**, **Close to the right**, **Close disconnected**, **Close all** | Close tabs. |

With **Confirm before closing** on (**Settings → Behavior**), ShellLeap asks before closing tabs or quitting while sessions are connected.

## Split panes

Put two terminals in one tab, side by side or one above the other. Right-click the tab, or use the split button in the tab bar:

- **Split right: SSH terminal** and **Split down: SSH terminal** open a second terminal on the same host.
- **Split right: local shell** opens a shell on your own computer next to it.
- **Close split** goes back to one pane.

In a local tab the items read **Split right: local shell** and **Split down: local shell**.

## Type in both panes

When a tab is split into two terminals, choose **Type in both panes** in the tab menu, the tab bar or the command palette. What you type goes to both terminals. This is useful for running the same thing on two servers. The tab shows a small radio icon while it is on. Choose **Stop typing in both panes** to turn it off.

## Local terminal

A shell on your own computer, in a tab next to your servers. Open it from **New session → Local terminal**, the **Local terminal** button on the empty Sessions screen, or **New local terminal** in the command palette.

- On Linux and macOS it runs your login shell (`$SHELL`), so your profile sets `PATH` as in a normal terminal.
- On Windows it runs PowerShell, or `cmd.exe` if PowerShell isn't found.

## Snippets

Snippets are commands you run often. Manage them on the **Snippets** page.

1. Click **New snippet**.
2. Give it a **Name** and a **Command**, for example `sudo tail -f /var/log/nginx/error.log`.
3. Under **Available on**, choose **All hosts** or **Selected hosts**.
4. Turn on **Run immediately** to press Enter after pasting. Turn it off to review the command first.

To run a snippet, click **Snippets** in the tab bar, or type its name in the command palette. In the snippet picker, **Send to** lists your open terminals: tick several to send the snippet to all of them at once.

## Find, copy and paste

- <kbd>Ctrl+F</kbd> opens **Find in terminal**. <kbd>Enter</kbd> goes to the previous match, <kbd>Shift+Enter</kbd> to the next, and <kbd>Esc</kbd> closes it.
- <kbd>Ctrl+Shift+C</kbd> copies the selection. <kbd>Ctrl+Shift+V</kbd> pastes. Both are also in the right-click menu.
- As you type a command name, ShellLeap may suggest one you have used. Press <kbd>→</kbd> to accept it.

## Keyword highlighting

Words like error, failed, warning and ok, and IP addresses, are coloured in output that has no colour of its own. Full-screen programs like vim are left alone. Turn it off with **Settings → Terminal → Highlight keywords**.

## When a session drops

Press <kbd>Enter</kbd> in a disconnected terminal to reconnect, or choose **Reconnect** in the tab menu.

With **Settings → Connection → Reconnect automatically** on, ShellLeap retries up to 5 times after an unexpected drop. A normal logout is not retried.

## Status bar

The bar at the bottom shows the active tab's state, its login, how long it has been connected and how many port forwards it has. For a connected SSH tab it also shows the server's load average (1 min) and memory use. On the right are counts of SSH, SFTP and local terminal tabs.

## Session logs

Turn on **Settings → Connection → Save session logs** to write each terminal session's output to a text file, with colours stripped. Logs go to `Documents/ShellLeap logs` unless you choose another **Log folder**. Files are named after the tab and the local date and time.

:::caution
Logs can contain secrets you type or print.
:::

## Command palette

Press <kbd>Ctrl+Shift+P</kbd> anywhere, or <kbd>Ctrl+K</kbd> when you are not in a terminal. Plain <kbd>Ctrl+K</kbd> is left to the shell in a terminal, where it deletes to the end of the line. The sidebar's **Search and connect** button opens it too.

Type a few letters to find:

- **Hosts**: <kbd>Enter</kbd> opens the default type, <kbd>Shift+Enter</kbd> the other one;
- **Tabs**: switch to an open tab;
- **Snippets**: run one in the current tab;
- **Actions**: **New local terminal**, split, **Type in both panes**, **Close tab**, **Reopen closed tab**, **New host**, **Import hosts from ~/.ssh/config**, **Lock ShellLeap**, **Toggle sidebar**, and **Set up AI…** or **AI settings**;
- **Go to**: Sessions, Hosts, Keychain, Snippets, Settings.

Type `user@server` to [quick connect](/docs/connecting/hosts-and-groups/#quick-connect). Use the arrow keys, or <kbd>Ctrl+N</kbd> and <kbd>Ctrl+P</kbd>, to move through the list, and <kbd>Esc</kbd> to close it.
