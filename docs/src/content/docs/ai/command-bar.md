---
title: Ctrl+I command bar
description: Describe what you want and get a command typed at your prompt, or start an AI task.
---

The AI bar sits at the bottom of each terminal. Describe what you want, and the command is typed at your prompt. Nothing runs until you press <kbd>Enter</kbd>.

<video controls muted loop playsinline preload="none" width="1400" height="902" poster="/docs/media/shellleap-ai-command-bar-poster.webp" aria-label="Recording: in a terminal on web-01, Ctrl+I opens the AI input at the bottom. Typing show the 5 biggest folders in /var puts the command du -sh /var/* 2>/dev/null | sort -hr | head -5 at the prompt without running it. Enter runs it and the five folders are listed, /var/log first."><source src="/docs/media/shellleap-ai-command-bar.mp4" type="video/mp4"></video>

## Use it

With AI on, each terminal opens with the bar at the bottom while your terminal keeps focus.

1. Press <kbd>Ctrl+I</kbd> to type in the bar.
2. Describe the command, like "find files over 1 GB".
3. Press <kbd>Enter</kbd>.

The command appears at your prompt. Read it, then press <kbd>Enter</kbd> in the terminal to run it. The bar stays open and is cleared for the next request.

If the command could do damage, a red warning says so: "It is at the prompt, not run: read it before you press Enter."

<kbd>Ctrl+I</kbd> is a different key from <kbd>Tab</kbd>, so tab completion in your shell is untouched.

## Keys in the bar

| Key | What it does |
| --- | --- |
| <kbd>Enter</kbd> | Send the request |
| <kbd>Shift+Enter</kbd> | New line |
| <kbd>Tab</kbd> | Switch between **Command** and **Task** |
| <kbd>Esc</kbd> | Go back to the terminal. The bar stays open. While a request is running, <kbd>Esc</kbd> cancels it and keeps your text. |

Only the **X** button closes the bar. <kbd>Ctrl+I</kbd> brings it back.

## Command and Task

The switch on the left of the bar has two modes:

- **Command**: AI writes one command at your prompt.
- **Task**: AI runs several commands, and asks you before changes. The task runs in the [AI chat](/docs/ai/chat/). See [AI tasks](/docs/ai/tasks/).

The bar keeps whichever mode you used last.

## Other buttons

- The chat button opens the [AI chat](/docs/ai/chat/) for this terminal.
- The **X** button closes the bar.

## From the right-click menu

Right-click in a terminal for **Write a command…** (<kbd>Ctrl+I</kbd>) and **Run a task with AI…**, plus **Explain selection** and **Summarise recent output**.

## Before AI is set up

If AI is not set up, <kbd>Ctrl+I</kbd> shows a hint, **Ctrl+I writes commands for you**, with **Set up AI** and **Don't show again**. After **Don't show again**, <kbd>Ctrl+I</kbd> goes to the shell as usual.
