---
title: Turn on AI
description: Choose a provider, add your own API key or a local model, and see what is sent and what is redacted.
---

AI in ShellLeap is optional and off until you turn it on. There is no ShellLeap account or AI service: you bring your own API key, or run a model on your own computer.

## Set it up

Open **Settings → AI and agents**. ShellLeap must be unlocked.

1. Turn on **Use AI**.
2. Choose a **Provider**:
   - **Anthropic**: Claude models through your own Anthropic API key.
   - **OpenAI-compatible**: OpenAI, OpenRouter, or any server that speaks the OpenAI chat API.
   - **On this computer**: Ollama, LM Studio or llama.cpp. ShellLeap sends your text only to that program. If the program also offers online models, choose one that runs on this computer.
3. For **OpenAI-compatible** and **On this computer**, fill in **Server URL**.
   - For OpenAI-compatible, it is the base URL, ending in `/v1` for most servers. The **OpenAI** and **OpenRouter** buttons fill it in for you.
   - For a local model, use this computer's address (`127.0.0.1`). With another address, your text goes to that machine, unless **Local models only** is on or the host allows only a model on this computer: then ShellLeap refuses. Redirects are refused. Type `localhost` and ShellLeap saves it as `127.0.0.1`.
4. Paste your **API key** and click **Save**. Most local servers need no key.
5. Optionally set a **Model**. Leave it empty for the default: `claude-opus-5-5` for Anthropic, `gpt-5` for OpenAI-compatible, `llama3.1` on this computer. With OpenRouter, use an OpenRouter model id such as `anthropic/claude-haiku-5.5`.
6. Click **Test** under **Test the connection**. It sends a two-word message and shows the answer and the model that gave it.

You can also open these settings from the command palette with **Set up AI…**, or from the hint that appears the first time you press <kbd>Ctrl+I</kbd> in a terminal.

## Your API key

- The key is stored encrypted with your master password.
- The window never sees it again. It shows **Saved** and a **Remove** button.
- It is only ever sent to the provider it belongs to.
- If you change the OpenAI-compatible server URL while a key is saved, ShellLeap asks in a system window, **Change the AI provider address**, before the key goes to the new address.

## Privacy settings

Under **Privacy** in the same tab:

- **Local models only**: refuse every provider that isn't on this computer. Turning it off asks for your master password.
- **Show each request first**: see exactly what will be sent, and where, and press **Send** yourself. Off by default. AI tasks don't show it: they send each command's output as they go.
- **Activity log**: every model request and agent action. **View** opens it, **Export…** saves a copy. See [Activity log](/docs/agents/activity-log/).

A local provider counts as local only when its URL names a loopback address such as `127.0.0.1` literally. ShellLeap's own port forwards don't count: a local address that is really a forward to a server is refused.

## What is sent

Only what a feature needs, and only when you ask:

| Feature | What goes to the model |
| --- | --- |
| <kbd>Ctrl+I</kbd> command | What you typed, the last 15 lines of the terminal, and the OS and shell |
| **Summarise recent output** | The last 400 lines of the terminal |
| **Explain selection** | The selected text |
| A question in the AI chat | Your question and the last 400 lines of the terminal. After a task, what the task ran and found |
| An AI task | The task, then each command's output, one step at a time |
| SFTP **Explain this file**, **Edit with AI…** | The file |
| SFTP **Ask about this folder…** | The folder listing and your question |

Follow-up questions resend the earlier turns of the conversation, to the same provider only.

Requests also give the name you gave the server in ShellLeap, and say whether it runs Linux, macOS, BSD or Windows, detected when you connect. On your own computer they name the OS and its shell.

## What is redacted

Every request is checked for secrets first. ShellLeap can't recognise every secret, but it replaces these with `[REDACTED]` before anything is sent:

- secrets ShellLeap knows: saved passwords, passphrases, private keys, your AI keys, and passwords you typed through the chat's password field, also in their base64 and URL-encoded forms;
- most of the values in a host's environment variables, and its startup command, which people often use for tokens. Short values, plain words, numbers and paths are left as they are;
- known formats: private key blocks, AWS keys, GitHub, GitLab, Slack, npm and Stripe tokens, Google API keys, `sk-…` API keys, JWTs, `Authorization` headers and passwords in URLs;
- passwords given on a command line, such as `--password x`, `mysql -pX` or `sshpass -p x`;
- long random-looking strings.

Terminal output is checked with wrapped lines joined, so a secret ShellLeap recognises is also found when it is split across two lines.

ShellLeap doesn't read files for AI when their names show they can hold secrets, such as private keys and `.env` files. A command you approve in an AI task, or one run at **Full control**, still can.

## Per-host limits

A host can be set never to send anything to AI, or only to a model on this computer. Production hosts send nothing by default. See [Production servers](/docs/connecting/production-servers/).
