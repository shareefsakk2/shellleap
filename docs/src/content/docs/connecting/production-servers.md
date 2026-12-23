---
title: Production servers
description: Mark a server as production so nothing from it goes to AI and agents can't use it unless you allow it.
---

Marking a server as production is a safety switch for the AI and agent features. It changes nothing about SSH or SFTP.

## Mark a host as production

Edit the host and turn on **Production** under **AI and agents**. A production host shows a **production** badge in the AI and agent settings.

Only hosts you mark count as production. A group's name never decides it.

## What production changes

- **Nothing from the host goes to AI.** The default for **Send output and files to AI** becomes **Default (never)**.
- **Agents can't use it** unless you choose otherwise.
- **Agents never get offered it on first use.** When an agent asks for a server you haven't decided on, ShellLeap asks you, but never for a production server.
- **ShellLeap asks for your master password** when you choose any agent level above Off.

## Send output and files to AI

This setting, under **AI and agents** in the host form, decides what may leave this host for an AI model:

| Choice | Meaning |
| --- | --- |
| **Default (allowed)** or **Default (never)** | Allowed for normal hosts, never for production hosts. |
| **Allowed** | Terminal output and files may be sent to your AI provider, after redaction. |
| **Only to a model on this computer** | Only a local model may get it. |
| **Never** | Nothing from this host is sent to AI. |

Agents can only use a host that is set to send data to cloud AI. A host set to **Never** or **Only to a model on this computer** can't be chosen for agents. Its row in the agent settings says why.

ShellLeap removes your saved passwords and keys from what it sends, whatever you choose here. It can't recognise every secret.

## Agent login

**Agent login** is an identity, a key or password, used instead of the host's normal identity when an agent connects. **Same as above** uses the normal one.

It has two limits:

- **It doesn't change the username.** Agents still log in as the **Username** set on the host. The hint in the app, "Pick a low-privilege account", is misleading here.
- **If the identity was deleted from the Keychain, the agent can connect with your own login**, and ShellLeap doesn't warn you. To check, edit the host: if **Agent login** shows **Select…** instead of a name, the identity is gone. Choose another one and save. If the identity exists but the server refuses it, ShellLeap doesn't try yours.

### Give agents a separate account

To let agents in as another, low-privilege account, save the server a second time:

1. Make the account on the server.
2. Add a host with the same address, a name such as "web-01 (agents)", the new account as **Username** and its key as **Identity**.
3. In the agent settings, choose a level for this host and set the original one to **Off**.

## Colour tag

To make production tabs stand out, give the host a **Colour tag**. It shows on the host card and the session tab.
