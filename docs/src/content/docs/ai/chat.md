---
title: AI chat
description: Ask about what a terminal printed, pick a suggestion, ask follow-ups, and type passwords without sending them to AI.
---

Each terminal has one AI chat for questions, summaries, explanations and AI tasks.

## Open it

- the round AI button at the bottom right of the terminal (**AI chat about this terminal**);
- the chat button in the [Ctrl+I bar](/docs/ai/command-bar/);
- **Explain selection** or **Summarise recent output** in the terminal's right-click menu.

The chat opens empty. Nothing is sent until you pick a suggestion or press <kbd>Enter</kbd>.

## Suggestions

An empty chat offers four suggestions to click:

- **Summarise recent output**
- **Explain the last error**
- **What should I check next?**
- **Anything risky in this output?**

Each one sends the last 400 lines of the terminal with it.

## Ask and Task

The switch next to the input has two modes:

- **Ask**: a question about this terminal's output.
- **Task**: AI runs several commands, and asks you before changes. See [AI tasks](/docs/ai/tasks/).

Press <kbd>Tab</kbd> in the input to switch. <kbd>Enter</kbd> sends, <kbd>Shift+Enter</kbd> starts a new line.

## Answers and commands

Answers show bold text, lists and headings. Commands in an answer have two buttons:

- **Copy**;
- **Add to the terminal (not run)**: types the command at your prompt. It is never run for you.

An answer with several lines of commands can only be copied. Run them one by one.

## Follow-ups

After an answer, type a follow-up question. The earlier turns of the conversation are sent with it, to the same provider only.

After a task, a question includes what the task ran and found. In **Task** mode, the input reads "Continue the task, like 'now fix it'", and a new task carries on from the last one.

## Show each request first

With **Show each request first** on (**Settings → AI and agents → Privacy**), the chat shows exactly what will be sent and where, and how many secrets were replaced with `[REDACTED]`. Click **Send** to send it, or **Cancel**.

While a request is being prepared, the chat says **Checking for secrets…**, then **Waiting for** the provider.

## Type a password without sending it

When a command asks for a password, use the key button next to the input: **Type a password or key in the terminal. It isn’t sent to AI.** What you type goes to the terminal, not to AI. If it shows up in the output later, ShellLeap replaces it in AI requests where it recognises it.

- <kbd>Enter</kbd> types it and presses Enter.
- <kbd>Shift+Enter</kbd> only types it.

## Hide or end the chat

- **Hide** (<kbd>Esc</kbd>) hides the chat. The round button brings it back with the conversation.
- **End this conversation** clears it. If a task is still running, ShellLeap asks **End this chat?** first. Ending the chat stops the task. A command it already typed may keep running in your terminal.
