---
title: Import from SSH config
description: Add the hosts you already have in ~/.ssh/config in one go.
---

If you already use `ssh` from a terminal, you can bring your hosts into ShellLeap from your SSH config.

<img src="/docs/media/shellleap-import-ssh-config.webp" width="1560" height="1280" decoding="async" alt="The Import from SSH config dialog over the Hosts page, reading ~/.ssh/config. bastion and metrics are marked Already added; web-1 and web-2 are selected and go via bastion; metrics uses the key id_ed25519. The button reads Import 3 hosts.">

## Import

1. On the **Hosts** page, click **Import**. You can also choose **Import hosts from ~/.ssh/config** in the command palette.
2. ShellLeap reads `~/.ssh/config`. To read another file, click **Choose file…**.
3. Tick the hosts you want, or **Select all**. Hosts you already have are marked **Already added**.
4. Click **Import *n* hosts**.

Importing only adds hosts. It never changes or removes hosts you already have.

## What is read

ShellLeap resolves each host the way `ssh` does: blocks are read in file order, and for single-value options the first value seen wins. `Include` lines are followed.

| SSH config | In ShellLeap |
| --- | --- |
| `Host` alias | The host's name |
| `HostName` | Address |
| `User` | Username |
| `Port` | Port |
| `IdentityFile` | A key in the Keychain that points to that file |
| `ProxyJump` | [Jump host](/docs/connecting/jump-hosts/) (only the first entry of a list) |
| `ForwardAgent` | **Forward SSH agent** |
| `LocalForward`, `RemoteForward`, `DynamicForward` | [Port forwards](/docs/servers/port-forwarding/) |

Only named hosts are imported, not patterns like `Host *`.

Each line in the list shows what was found: the key file (marked **(file not found)** if it is missing), **via** a jump host, the number of forwards, and **agent forwarding**. Forwards ShellLeap can't use are listed as **not supported**.

## Keys

A key file is not copied into ShellLeap. The Keychain entry stores the file's path, and the file is read each time you connect.

Hosts without a key file use your SSH agent or ask for a password when you connect.

## Jump hosts that weren't ticked

If a host you import goes through a jump host you didn't tick, the jump host is imported too, because it is needed to connect.
