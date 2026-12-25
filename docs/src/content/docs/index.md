---
title: Introduction
description: What ShellLeap is, what it does, and where your hosts and keys are kept.
---

ShellLeap is a free, open-source SSH and SFTP client for Linux, Windows and macOS. It is released under the GNU General Public License v3.0 or later.

There is no account and no cloud sync. Your hosts, passwords and keys stay on your computer. Saved hosts, passwords and pasted keys are encrypted with a master password.

<img src="/docs/media/shellleap-ssh-sftp-client.webp" width="2080" height="1340" decoding="async" alt="ShellLeap with two tabs open on web-01, an SSH terminal and an SFTP tab. The SFTP tab shows the local Downloads folder beside the server&#x27;s /srv/app folder, with a terminal on the same server split below it.">

## What it does

- **Saved hosts.** Keep servers in groups, search them, and open an SSH terminal or an SFTP browser from the same entry. See [Hosts and groups](/docs/connecting/hosts-and-groups/).
- **Tabs and split panes.** Sessions keep running when you switch tabs or pages. Put two terminals in one tab, and type in both at once. See [Terminal](/docs/servers/terminal/).
- **Two-pane SFTP.** Your computer on one side, the server on the other. Drag files between them. See [SFTP](/docs/servers/sftp/).
- **Command palette.** Press <kbd>Ctrl+Shift+P</kbd> to open a host, switch tabs, run a snippet or type `user@server` to connect to a new one.
- **Keychain.** Store a password or SSH key once and use it on as many hosts as you like. See [Keychain](/docs/connecting/keychain/).
- **Jump hosts and port forwarding.** Reach a server through a bastion, and forward ports over the connection. See [Jump hosts](/docs/connecting/jump-hosts/) and [Port forwarding](/docs/servers/port-forwarding/).
- **Host key checks and two-step logins.** You confirm a server's key the first time, and you are warned if it changes. One-time codes and other login questions are asked in the app.
- **Import and backup.** Add hosts from `~/.ssh/config`, and move your hosts, passwords and keys to another computer in one encrypted file.

## Optional AI

AI is off until you turn it on. You bring your own API key, or run a model on your own computer. With AI on you can:

- press <kbd>Ctrl+I</kbd> in a terminal and describe a command; it is typed at your prompt but never run for you;
- ask about terminal output in the AI chat;
- hand an AI task to a terminal, and approve each change it wants to make.

The text a feature needs goes to the provider you choose. Saved passwords and keys, and other secrets ShellLeap recognises, are replaced with `[REDACTED]` first. See [what is sent](/docs/ai/turn-on-ai/#what-is-sent), or start with [Turn on AI](/docs/ai/turn-on-ai/).

## Agents

Coding agents such as Claude Code can use your saved servers through ShellLeap. You choose, per agent and per server, what each one may do. ShellLeap makes the SSH connection and doesn't hand over your saved passwords or keys, but a command an agent runs can [still print a secret](/docs/agents/keys/). Start with [Connect an agent](/docs/agents/connect/).

## Get help

- Report a problem or ask for a feature on the [GitHub issue tracker](https://github.com/shareefsakk2/shellleap/issues).
- Read the source on [GitHub](https://github.com/shareefsakk2/shellleap).
