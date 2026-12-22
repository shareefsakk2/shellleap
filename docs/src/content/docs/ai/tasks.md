---
title: AI tasks
description: Hand a task to AI in a terminal, choose per server what it may do, and approve each change.
---

An AI task runs several commands in your terminal tab, one at a time, to do something like "find out why nginx won't start". You see each command and its output in the [AI chat](/docs/ai/chat/).

<video controls muted loop playsinline preload="none" width="1400" height="902" poster="/docs/media/shellleap-ai-task-poster.webp" aria-label="Recording: an AI task on web-01, find out why the disk is filling up. The task panel runs df -h / and du on /var/log by itself, then proposes rm -rf /var/log/archive in red. A system window asks Run this in your web-01 terminal? and warns it can’t be undone. Deny is clicked and the panel reads: You denied the command, so the task stopped."><source src="/docs/media/shellleap-ai-task.mp4" type="video/mp4"></video>

## Start a task

- In the [Ctrl+I bar](/docs/ai/command-bar/), switch to **Task** (<kbd>Tab</kbd>), describe the task and press <kbd>Enter</kbd>.
- In the AI chat, switch to **Task** and send it.
- Right-click in the terminal and choose **Run a task with AI…**.

Only one task runs per terminal at a time.

:::note
Each command's output goes to your AI provider so it can choose the next step. Secrets ShellLeap recognises are replaced with `[REDACTED]` first.
:::

## How it runs

1. The model proposes one command. The chat shows **Choosing the next command…**.
2. ShellLeap decides whether it may run on its own, needs your yes, or stops the task. This depends on the level for that server.
3. The command is typed in your terminal and run. You see it happen.
4. The output goes back to the model, which proposes the next command or finishes.

A task stops after 12 steps. It waits up to 5 minutes for a long, silent command such as `find` or `du | sort`. Click a command in the chat to see its output. **Stop** ends the task; the last command may still be running in your terminal.

A task never types into a terminal that is still busy with an earlier command, or that is asking a question.

## Levels per server

You choose per saved server what AI tasks may do:

| Level | What happens |
| --- | --- |
| **Ask me first** | The first AI task here asks you which level to use. |
| **Off** | AI tasks can't run on this server. |
| **Read only** | Commands on ShellLeap's read-only list run on their own. The task stops at any other command. |
| **Ask before changes** | Commands on the read-only list run on their own. Anything else waits for you to click **Run**. |
| **Full control** | Every command runs without asking, deletes included. |

Set them in **Settings → AI and agents**, under **Privacy → AI tasks**. Choosing **Full control** asks for your master password. A lower level applies at once: a task stops if it is doing something the new level doesn't allow. A command it already typed may still be running in your terminal.

Commands that print a file named like a private key, `.env` or credentials file aren't on the read-only list. Tasks go by the name in the command, so a link or copy under another name isn't recognised. On Windows servers, and any whose system ShellLeap can't tell, no command counts as read-only.

The list is short: the same commands as [Read only for agents](/docs/agents/access-levels/#what-read-only-can-run). In a task they can also be joined with pipes, and `journalctl` and `systemctl` count only with `--no-pager`. `git`, `docker` and `sort` aren't on it. **Read only** is a safeguard, not a guarantee: for a server that matters, connect with a login that has only read permission.

### The first task on a server

On a server set to **Ask me first**, the first task opens a system window, **AI tasks on this server**, asking "How much may AI tasks do on *server*?". The buttons are **Cancel**, **Read only** and **Ask before changes**. Your answer is saved for that server. To choose **Full control**, use Settings.

An SSH tab whose login matches no saved host is treated as **Ask before changes** each time.

## Approvals

With **Ask before changes**, each command that isn't read-only opens a system window:

- **AI wants to run a command**: "Run this in your *server* terminal?", with the command. Buttons: **Deny** and **Run**.
- **AI wants to run a destructive command**: the same, in red, with a note that it can't be undone. Buttons: **Deny** and **Run it**.

**Deny** stops the task: "You denied the command, so the task stopped."

The question is a native system window, not part of the ShellLeap page. Commands, run or denied, are recorded in the [Activity log](/docs/agents/activity-log/).

A command with `!` in it is refused, because bash could rewrite it from your history, and it would not run as you approved it.

## Local terminal tabs

AI tasks also run in local terminal tabs, on your own computer. There, the level is fixed:

- Local tabs are always **Ask before changes**. Commands on the read-only list run on their own; anything else waits for you to click **Run**, in red if it can't be undone. Settings shows this as a fixed row, **This computer**, under **Local terminal tabs**.
- The approval window asks "Run this in your local terminal, on this computer?".
- There is no **Full control** for local tabs, and nothing in Settings can raise it.
- In the activity log, local tabs are named **This computer**.

**Not on Windows yet.** On Windows, AI tasks refuse to type into local terminals, because PowerShell and cmd don't clear a half-typed line the way ShellLeap needs. Use an SSH tab, or run the command yourself.

## When a task stops

The chat says why. Common reasons:

- "AI tasks are off for *server*. You can change this in Settings → AI."
- "The next command … AI tasks may only read on *server* (Read only), so the task stopped."
- "The command hasn't returned to the prompt: it may be waiting for input."
- "Your terminal is still busy with a command from the earlier task, so nothing was typed."
- "The command is still running after 5 minutes, so the task stopped. It keeps running in your terminal."
- "The tab was closed, so the task stopped."
- "Stopped: the server's settings changed." You marked it **Production**, changed its data setting, address or login, or deleted it while the task ran.
- "Stopped after 12 steps."
