---
title: Jump hosts
description: Reach a server through a bastion or jump host.
---

A jump host (also called a bastion) is a server you connect through to reach another server that you can't reach directly.

## Set a jump host

1. Save the jump host as a normal host first.
2. Open the host you want to reach, and click **Edit…** in its card menu.
3. Under **Network and tunneling**, choose the jump host in **Jump host**.
4. Click **Save host**.

**None (direct connection)** connects straight to the server.

ShellLeap logs in to the jump host with that host's own identity, then opens the connection to the target through it. Each host keeps its own login.

## Chains

A jump host can have a jump host of its own. ShellLeap connects each hop in turn, outermost first.

## File transfer

The jump host applies to SFTP tabs too. For the same job in other tools, see [SFTP through a jump host](/docs/guides/sftp-through-jump-host/).

## From your SSH config

[Import from SSH config](/docs/connecting/import-ssh-config/) turns `ProxyJump` into a jump host. Only the first entry of a comma-separated `ProxyJump` list is used. If the jump host isn't saved yet, the import adds it too.

## When it fails

Errors name the hop that failed, for example:

- `Jump host bastion: …` when ShellLeap can't log in to the jump host;
- `Jump host bastion could not reach 10.0.0.5:22 (…)` when the jump host can't open a connection to the target;
- `Jump host not found: edit this host` when the saved jump host was deleted;
- `Jump hosts form a loop: edit this host` when two hosts use each other as jump hosts.

The host card shows which host it connects through.
