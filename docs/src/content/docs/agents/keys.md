---
title: How ShellLeap keeps keys from agents
description: ShellLeap makes the SSH connection itself and doesn't hand your saved passwords or keys to agents. How that works, and where it stops.
---

An agent paired with ShellLeap can work on your servers, but ShellLeap doesn't give it the passwords or keys that open them. This page explains how that works, and where it stops.

## ShellLeap makes the connection, not the agent

Through ShellLeap, the agent doesn't open the SSH connection itself. It asks ShellLeap to run a tool, such as "read this file on web-01". ShellLeap opens the SSH connection with the credentials in your vault, does the work, and sends back only the result.

The credentials stay in ShellLeap's main process, decrypted only while ShellLeap is unlocked. No tool reads them out of the vault:

- **list_hosts** and **get_host** give the name, address, user, port, group, jump host and port forwards. Never passwords or keys.
- The agent gets a token for ShellLeap, not for your servers. Revoke the agent, and the token stops working. What the agent has already read stays with it.

## New server keys are yours to trust

The first time an agent reaches a server whose key ShellLeap hasn't seen, ShellLeap shows you a **Trust this server?** window with the key's fingerprint. The agent's request waits for your answer. **Trust and connect** saves the key, for your own connections too, and the request carries on. **Deny**, or no answer within two minutes, refuses it. The agent can never accept a key for itself.

If a server's key has changed, ShellLeap refuses without asking, for agents and for you. See [Hosts and groups](/docs/connecting/hosts-and-groups/).

## Files with known secret names are refused

Files that can hold secrets by their name or folder, such as private keys, `.env` files and credential files, are refused when an agent asks to read them. A copy under an unrelated name or inside an archive isn't recognised.

## Secrets in output are replaced

Everything an agent gets back passes through the same redaction as AI requests. Saved passwords, passphrases and private keys, most of the values in your hosts' environment variables, and known token formats are replaced with `[REDACTED]`. See [what is redacted](/docs/ai/turn-on-ai/#what-is-redacted).

## Your SSH agent is not exposed

Agents can't type in a terminal that forwards your SSH agent to the server, because whatever runs there could use every key in it.

## A separate account if you want one

Give agents [a separate low-privilege account](/docs/connecting/production-servers/#give-agents-a-separate-account) on the server. **Agent login** on a host changes only the key or password an agent connects with, not the username. If that saved login was deleted from the Keychain, the agent can connect with your own login, so [check that it still exists](/docs/connecting/production-servers/#agent-login).

## You see what it does

Actions are recorded in the [Activity log](/docs/agents/activity-log/), and every change under **Ask before changes** waits for you.

:::note
An agent with **Full control** can still run any command as the login it uses, including commands that print a file. ShellLeap replaces the secrets it recognises in the output, but it can't recognise every secret. Use **Read only** or **Ask before changes** where that matters, and give agents a low-privilege account.
:::
