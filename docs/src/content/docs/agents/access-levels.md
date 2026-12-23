---
title: Access levels
description: Choose per agent and per server what an agent may do, including the This computer level for local terminal tabs.
---

For each agent you make one choice per server, and one for **This computer**. Change them on the agent's card in **Settings → AI and agents**, or when you pair it.

## Server levels

| Level | What the agent may do |
| --- | --- |
| **Ask me first** | Listed by name only; you choose when the agent first uses it. Production servers are never offered. |
| **Off** | Can't see this server. |
| **Read only** | Reads files, logs and status, and runs only commands from a list of read-only commands. |
| **Ask before changes** | Reads freely. Every change opens a window for you to allow or deny. |
| **Full control** | Reads and changes anything without asking, deletes included. |

On a server whose shell ShellLeap doesn't recognise as Linux, macOS or BSD, such as a Windows server, read-only commands and following a log are refused. Listing, reading and searching files still work.

### What Read only can run

**Read only** runs one command at a time, only from this list, and only with common options:

- **Files:** `ls`, `stat`, `du`, `df`, `find`, `cat`, `head`, `tail`, `wc`, `grep`
- **System:** `free`, `uptime`, `uname`, `nproc`, `lscpu`, `lsblk`, `hostname`, `date`, `pwd`, `whoami`, `id`, `w`, `who`, `last`, `ps aux`, `ps -ef`
- **Network:** `ss`, `netstat`, `ip addr`, `ip link`, `ip route`, `ip neigh`
- **Services and logs:** `systemctl status` and a few other `systemctl` queries, `journalctl`, `dmesg`

Anything else is refused, including `git`, `docker`, `kubectl` and `sort`, and so are pipes, wildcards and search patterns such as `a|b`. The agent has separate tools to list containers and to search for files by name. With **Ask before changes**, it can ask you to run other commands.

:::caution
**Read only** is a safeguard, not a guarantee. ShellLeap goes by the names of files and this list of commands. A file on the server can also be swapped at the moment it is read, and ShellLeap can't always notice. For a server that matters, give agents [a separate low-privilege account](/docs/connecting/production-servers/#give-agents-a-separate-account) that has only read permission, and only on what you're happy for the agent to see.
:::

### Giving more access

- Raising a level always asks in a system window, **Give an agent more access**, and explains what the new level allows.
- For **Full control**, and for any level above **Off** on a production server, it also asks for your master password.
- Lowering a level never asks. It takes effect at once, and what the agent is doing on that server that the new level doesn't allow is stopped. Following a log goes on at **Read only**. What it already did stays done, and a command it typed in your terminal tab keeps running there.
- Marking a server **Production**, setting it never to send data to AI, changing its address or login, and deleting it stop agents and AI tasks in the same way.
- To stop a command, ShellLeap asks the server to end it. Servers with OpenSSH older than 7.9, such as Ubuntu 18.04, ignore that request, so there ShellLeap finds the command's process with `ps` and ends it itself. Some commands can still run on, for example one that runs as another user through `sudo`. If the server doesn't confirm that it ended, ShellLeap tells you and the agent. Log in and check if it matters. A command that started its own background program can also leave that running.
- If the change can't be saved, for example because the disk is full, it still applies, and ShellLeap tells you. It tries to save the change again every minute and when you close it. It also keeps an encrypted note of the change. If ShellLeap is ended by force or the computer loses power, the next start uses the lower setting and names the agent and server; it stays that way until you give more access again. If ShellLeap can't write the note either, for example because the disk can only be read, it asks before closing, because the old setting would be back after a restart. After a forced stop it is back then, without a question. Changes to a server itself, such as **Production**, are saved again only when you next change a server.

A server that is set never to send data to AI, or only to a model on this computer, can't be used by agents. Its row says why. See [Production servers](/docs/connecting/production-servers/).

### First use

Servers you haven't decided on appear in the agent's host list by name only, marked **not decided**, so it knows they exist. When an agent uses one, ShellLeap asks you once in a system window, **An agent wants to use a server**, with **Keep off**, **Read only** and **Ask before changes**. Your answer is saved on the agent's card. That window doesn't offer **Full control**: you choose it in Settings. Production servers are never offered this way.

## Approving changes

With **Ask before changes**, each change opens a system window:

- **Agent wants to make a change**, with the command or change and the server it is for, and **Deny** and a button for the action, such as **Upload**, **Move** or **Type and run**.
- **Agent wants to make a destructive change**, in red, for things that can't be undone. These are asked every time.

For a command that only reads, a third button, **Allow for 15 minutes**, allows the same exact request again for 15 minutes without asking. It is never offered for a command that changes something. Locking, **Stop all agents**, revoking and changing a level all forget these.

A request too long to show in one window is refused. The agent is told to split it up.

## This computer

The first row on each agent's card is **This computer**, under the heading **Local terminal tabs**. It is the agent's level for your local terminal tabs, the shells on your own computer.

| Level | What the agent may do |
| --- | --- |
| **Ask me first** | The first time the agent reads or types in a local terminal tab, you choose. |
| **Off** | Can't see your local terminal tabs. |
| **Read only** | Reads what your local terminal tabs show. Never types in them. |
| **Ask before changes** | Reads freely. Every time it types in a local tab, a window shows you what first. |
| **Full control** | Types and runs anything in your local tabs without asking, deletes included. |

What it covers:

- **Only terminal tabs.** Agents can read a local tab and type in it. They have no file tools for this computer, but a command typed in a local tab can read and change your files. The file, SFTP, command and port forward tools work on servers. Uploads and downloads for a server do read or create a file on this computer: each one asks you first, except on a server set to **Full control**.
- **Tabs are named "This computer (tab N)"** in what the agent sees, unless you set **This computer** to **Off**.
- **First use asks once**, in a system window titled **An agent wants to use this computer**, with **Keep off**, **Read only** and **Ask before changes**.
- **You choose Full control in Settings**, and ShellLeap asks for your master password.
- **Typing is refused on Windows.** PowerShell and cmd don't clear a half-typed line the way ShellLeap needs. Reading local tabs still works.

:::danger
Local tabs run as you, with your files, settings and keys. If you started `ssh` or `sudo` in a tab, what the agent types goes there instead. Think twice before choosing **Full control** for **This computer**.
:::

Before typing, ShellLeap clears whatever is already on the line, so pressing Enter runs only what you approved. If an editor or another program is open in that tab, the text goes to it instead.
