---
title: ShellLeap compared with similar tools
description: How ShellLeap compares with other tools that give coding agents SSH access, and with other SSH clients. Where it is stronger, and where others are.
---

Two kinds of tools overlap with ShellLeap: tools that let a coding agent such as Claude Code work on your servers, and SSH clients. This page compares ShellLeap with the closest ones in each group.

**How this was made.** The other tools' columns use only what their own pages said when we read them on 23 December 2026, quoted or paraphrased closely. We have not installed or tested any of them. "Not stated" means the page we read didn't say, not that the tool lacks it. Things change; if something here is wrong or out of date, please [open an issue](https://github.com/shareefsakk2/shellleap/issues) and we will fix it. ShellLeap's own column comes from its source code and docs for version 1.2.7.

## Which to pick

- **You want a free, GPL-licensed SSH and SFTP client with no account, where agents can use your saved servers with limits you set.** That is ShellLeap.
- **You want agent access to servers from a command line, or on an Intel Mac, with signed and notarized Mac builds today.** Look at [mcp-ssh-manager](https://github.com/bvisible/mcp-ssh-manager). It is MIT-licensed, and its README says its macOS builds are signed and notarized.
- **You want an SSH and SFTP client with agent access that also runs on iOS and Android (beta), and you are fine with source-available rather than open-source licensing.** Look at [ShellVibe](https://github.com/klc/shellvibe).
- **You want a general terminal with a large plugin community.** [Tabby](https://github.com/Eugeny/tabby) is MIT-licensed and widely used.
- **You need sync across phone and desktop, or team sharing.** [Termius](https://termius.com/pricing) has them, on paid plans.

## Agent access to your servers

| | **ShellLeap** | **mcp-ssh-manager** | **ShellVibe** |
| --- | --- | --- | --- |
| What it is | A desktop SSH and SFTP client with a local MCP server | An MCP server with a desktop app and a command-line tool | A desktop SSH and SFTP client with a localhost MCP server |
| Licence | GPL-3.0-or-later (open source) | MIT | "Source available" under the Functional Source License; its README says it is "not OSI-approved open source" |
| Account | None, and no cloud sync | Not stated | None for core use; an optional account is used for cloud backup and sync |
| Platforms | Linux, Windows, macOS (Apple silicon only) | Desktop app: macOS (Apple silicon and Intel), Windows (x64 and Arm), Linux; command line needs Node 18 or later | macOS, Windows, Linux; iOS and Android in beta |
| Installers | Windows installer is unsigned. The Mac build is not notarized by Apple. See [Install](/docs/getting-started/install/). | macOS "signed and notarized"; Windows "not code-signed yet"; Linux unsigned | macOS signed and notarized; Windows "not code-signed yet" |
| Access limits | Per agent and per server: Off, Read only, Ask before changes, Full control | Per server: approval "never", "destructive" or "always"; a `readonly` mode; allow and deny patterns | Per host: Read only, Ask before changes, Full access |
| Approval before changes | A ShellLeap window shows the command or change and waits for you | Off until you switch it on per server; its control interface or desktop app then shows the command "in full" | "Per-host approval" before an agent acts; what the approval window shows is not stated |
| Do agents receive saved passwords or keys? | ShellLeap doesn't hand them over, and replaces the secrets it recognises in output. It can miss some, and a command can print a secret | Not stated. The README says saved passwords can go into its encrypted vault. | No: its README says an agent sees a host as "an opaque id rather than a hostname or credential" |
| Activity record | Encrypted per entry, each entry carries a hash of the one before it, so edits show | An audit log file; how it is protected is not stated | An audit log; how it is protected is not stated |

**Where the others are stronger:** mcp-ssh-manager has signed and notarized macOS builds, runs on Intel Macs, can be used without a desktop app, and its README lists tools ShellLeap doesn't have, such as read-only database queries. It also has an opt-in guard (`ssh-manager guard install`) that makes Claude Code refuse `ssh`, `scp`, `sftp` and remote `rsync` in its own shell. ShellVibe has signed and notarized macOS builds, mobile apps (beta), and its README lists runbooks and the hook mentioned below. ShellLeap is young and small: 9 GitHub stars on 23 December 2026, against 587 for mcp-ssh-manager.

**Where ShellLeap differs:** it is open source under the GPL, needs no account at all, and its activity log is chained so that a changed entry, or one removed from the middle, is detected. Whether that makes it safer than the others is not something we have tested.

### One limit all of these share

The levels and approvals apply only to what goes through the tool. An agent that also has its own terminal can run `ssh` there, and none of it applies. mcp-ssh-manager's README says so, and offers an opt-in hook for Claude Code that refuses `ssh`, `scp`, `sftp` and remote `rsync` in the agent's shell; it calls the hook "a guard against accidents, not a security boundary". ShellVibe's README describes an optional hook for Claude Code, Codex and Cursor (macOS and Linux) that sends an agent's own `ssh`, `scp`, `sftp` and `rsync` back through its tools. We found nothing like either hook in ShellLeap's code or docs, so with ShellLeap the limit stays. See [Use Claude Code on your servers, safely](/docs/agents/claude-code/#what-shellleap-does-and-what-it-doesnt).

## SSH clients

| | **ShellLeap** | **Termius** | **Tabby** | **WindTerm** |
| --- | --- | --- | --- | --- |
| Price | Free | Free plan; Pro "$10 / month when paid annually" | Not stated on the page we read | "Completely FREE for commercial and non-commercial use without limitations" |
| Licence | GPL-3.0-or-later | Not stated on the pages we read | MIT | Apache-2.0 for released source, which its README calls a "partial" open source project |
| Platforms | Linux, Windows, macOS (Apple silicon only) | Mac, Windows, Linux, iOS, Android | Windows, macOS, Linux | Windows, macOS, Linux |
| SFTP | Two-pane, with drag and drop | Dual-pane on desktop, with drag and drop | A built-in SFTP panel on SSH tabs, which also uploads whole folders (from its [source code](https://github.com/Eugeny/tabby/tree/master/tabby-ssh/src/components)); a community plugin, "sftp-tab", opens SFTP in a tab | Integrated sftp and scp client |
| Local encrypted vault | Yes, AES-256-GCM, key from your master password | "Local vault" on the free plan | An "integrated encrypted container for SSH secrets and configuration" | "Enhanced protection of the session username and password"; how is not stated in the README |
| Cloud sync | None, by design | Paid plans | A community plugin | Not stated |
| Agent access to servers | Yes, built in | Not found in Termius on the pages we read. Its maker offers a separate AI agent for servers, [GloriaOps](https://gloriaops.com), in early access | Two community plugins are listed: "mcp-server", described as an MCP server that connects assistants such as Cursor and Windsurf to Tabby, and "cctabs", for named tabs of Claude Code and Codex CLI sessions. We haven't tested either | Not found |

**Where the others are stronger:** Termius works on phones and syncs, has team plans, and also does Telnet, Mosh and serial connections. Tabby has a very large user base (about 75.9 thousand GitHub stars when we read it) and plugins. WindTerm advertises high performance and low memory use, in benchmarks it published itself.

**Where ShellLeap differs:** it is free with no paid tier and no account, keeps your hosts and keys on your computer, and lets coding agents work on your saved servers, with access set per agent and per server. For the others it is "not found", not "absent". If sync, phones or teams matter to you, choose one of them.

## What ShellLeap does not do

- No sync between devices, and no password recovery. If you forget your master password, the vault can't be opened.
- No iOS or Android app. The Mac build is for Apple silicon only.
- The Windows installer is unsigned and the Mac build is not notarized by Apple. See [Install](/docs/getting-started/install/) for the steps.
- Agents only work while ShellLeap is open and unlocked.
- Whole folders can't be transferred over SFTP yet; only files.

Sources for the other tools: [mcp-ssh-manager README](https://github.com/bvisible/mcp-ssh-manager), [ShellVibe README](https://github.com/klc/shellvibe), [Termius pricing](https://termius.com/pricing) and [download page](https://termius.com/download), [Termius documentation](https://docs.termius.com/getting-started/what-is-termius) and its [SFTP page](https://docs.termius.com/organize-and-connect-to-hosts/managing-files-with-sftp), [GloriaOps](https://gloriaops.com), [Tabby README](https://github.com/Eugeny/tabby), [WindTerm README](https://github.com/kingToolbox/WindTerm). All read on 23 December 2026.
