---
title: Access levels
description: Choose per agent and per server what an agent may do, including the This computer level for local terminal tabs.
---

For each agent you make one choice per server, and one for **This computer**. Change them on the agent's card in **Settings → AI and agents**, or when you pair it.

## Server levels

| Level | What the agent may do |
| --- | --- |
| **Ask me first** | Hidden until the agent asks for it; then you choose. Production servers are never offered. |
| **Off** | Can't see this server. |
| **Read only** | Reads files, logs and status. Never changes anything. |
| **Ask before changes** | Reads freely. Every change opens a window for you to allow or deny. |
| **Full control** | Reads and changes anything without asking, deletes included. |

### Giving more access

- Raising a level always asks in a system window, **Give an agent more access**, and explains what the new level allows.
- **Full control**, and any level above **Off** on a production server, also need your master password.
- Lowering a level never asks.

A server that is set never to send data to AI, or only to a model on this computer, can't be used by agents. Its row says why. See [Production servers](/docs/connecting/production-servers/).

### First use

Servers you haven't decided on appear in the agent's host list by name only, marked **not decided**, so it knows they exist. When an agent uses one, ShellLeap asks you once in a system window, **An agent wants to use a server**, with **Keep off**, **Read only** and **Ask before changes**. Your answer is saved on the agent's card. **Full control** can only be set in Settings. Production servers are never offered this way.

## Approving changes

With **Ask before changes**, each change opens a system window:

- **Agent wants to make a change**, with exactly what will happen and on which server, and **Deny** and a button for the action, such as **Upload**, **Move** or **Type and run**.
- **Agent wants to make a destructive change**, in red, for things that can't be undone. These are asked every time.

For commands, a third button, **Allow for 15 minutes**, allows the same exact request again for 15 minutes without asking. It is never offered for destructive changes. Locking, **Stop all agents**, revoking and changing a level all forget these.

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

- **Only terminal tabs.** Agents can read a local tab and type in it. They never get file access on this computer. File, SFTP, command and port forward tools work on servers only.
- **Tabs are named "This computer (tab N)"** in what the agent sees, unless you set **This computer** to **Off**.
- **First use asks once**, in a system window titled **An agent wants to use this computer**, with **Keep off**, **Read only** and **Ask before changes**.
- **Full control needs your master password**, set in Settings only.
- **Typing is refused on Windows.** PowerShell and cmd don't clear a half-typed line the way ShellLeap needs. Reading local tabs still works.

:::danger
Local tabs run as you, with your files, settings and keys. If you started `ssh` or `sudo` in a tab, what the agent types goes there instead. Think twice before choosing **Full control** for **This computer**.
:::

Before typing, ShellLeap clears whatever is already on the line, so pressing Enter runs only what you approved. If an editor or another program is open in that tab, the text goes to it instead.
