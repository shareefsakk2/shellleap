---
title: Use Claude Code on your servers, safely
description: Let Claude Code work on your servers over SSH, with limits you set. Start read-only on one server, then allow changes one approval at a time.
---

This is a walk-through for a first session: pair Claude Code with ShellLeap, let it read from one server, then let it try a change and see the approval window. The reference pages say more about each part: [Connect an agent](/docs/agents/connect/), [Access levels](/docs/agents/access-levels/), [How ShellLeap keeps keys from agents](/docs/agents/keys/) and [Activity log](/docs/agents/activity-log/).

The idea: through ShellLeap, Claude Code never connects to your server itself. It asks ShellLeap, on your own computer, to do things. ShellLeap makes the SSH connection with the credentials in its vault, checks what that agent may do on that server, and sends back only the result.

## Before you start

- ShellLeap is [installed](/docs/getting-started/install/), open and **unlocked**. Agents only work while ShellLeap is open and unlocked.
- You have at least one server saved. See [Hosts and groups](/docs/connecting/hosts-and-groups/).
- Pick the server for this first session. A test or staging server is best.
- **Optional, and a good idea:** give that server an **Agent login**, a separate low-privilege account that ShellLeap uses only when an agent connects. See [Production servers](/docs/connecting/production-servers/#agent-login).
- Servers that matter should be marked **Production**. Agents can't use a production server unless you choose otherwise, and giving an agent access to one asks for your master password.

You don't need an AI provider set up in ShellLeap. The agent brings its own model.

## 1. Pair Claude Code, with one server at read only

1. Open **Settings → AI and agents** and scroll to **Agents**.
2. Turn on **Allow agents**. ShellLeap asks for your master password.
3. Click **Pair an agent…** and name it, for example "Claude Code on this laptop".
4. Set your levels:
   - the server for this session: **Read only**;
   - every other server: **Off**;
   - **This computer**: **Off**.
5. Type your master password and click **Pair**. A system window asks you to confirm the list: **Give "Claude Code on this laptop" this access?**

**Off** means the agent can't see that server at all. A server left on **Ask me first** shows up in the agent's list by name only, marked **not decided**, and ShellLeap asks you the first time the agent tries to use it.

ShellLeap then shows **Set up the agent** with a `claude mcp add --transport stdio --scope user shellleap …` command. Copy it and run it in a terminal.

:::caution
This is the only time the token is shown. ShellLeap keeps only a hash of it. Anyone with the token can use what you allow this agent while ShellLeap is open and unlocked. If it leaks, revoke the agent.
:::

## 2. Ask for something read-only

Start Claude Code and ask, with your server's name:

> Look at the last 50 lines of the error log on *web-01* and tell me what is failing.

Claude Code may call tools such as `list_hosts` and `tail_log`. ShellLeap checks each call, opens the SSH connection itself, and hands back only the output.

While it runs, click **Activity** in ShellLeap's footer. The **Agent activity** panel lists what is running now and what finished, with timings and the reason for anything refused.

Then check that the safeguards hold. Try these, which should be refused or changed:

- Ask Claude Code to **read a `.env` file** or a private key on the server. ShellLeap refuses files on its list of secret names and folders, such as `.env` and `id_ed25519`. A copy under an unrelated name or inside an archive isn't recognised.
- Ask it to **restart a service**. That isn't on the read-only list, so at **Read only** it is refused. (**Read only** can still run commands, but only from [a short list](/docs/agents/access-levels/#what-read-only-can-run), with no pipes, redirects, variables, wildcards or `sudo`.)
- If a log line holds a saved password or a known token format, the agent gets `[REDACTED]` in its place. See [what is redacted](/docs/ai/turn-on-ai/#what-is-redacted).

## 3. Let it try a change, with approval

1. In **Settings → AI and agents**, open the agent's card and change the server to **Ask before changes**. Raising a level always asks in a system window, **Give an agent more access**.
2. Ask Claude Code to make a small change, such as restarting a service or creating a file in a test folder.
3. A ShellLeap window opens, **Agent wants to make a change**, with the command or change and the server it is for. Read it, then click **Deny** or the action button.

Things to know:

- The window belongs to ShellLeap's main process, not to a page, and ShellLeap has no tool that lets an agent answer it. A program that can control your mouse or keyboard still could.
- If a command only reads (it passes the same read-only list that **Read only** uses), the window has a third button, **Allow for 15 minutes**, for that exact request. A command that changes something, such as restarting a service, never gets it. Destructive changes (they appear in red) are asked every time.
- If you deny a request, the same request within a minute is refused without asking again. If nobody answers within 2 minutes, nothing is done.
- If a request is too long to read in one window, it is refused and the agent is told to split it up.
- **Full control** skips all of this. You choose it in Settings, and ShellLeap asks for your master password. Don't use it on a server you wouldn't let someone type on unwatched.

## 4. Look at what happened

Open **Settings → AI and agents → Privacy → Activity log → View**. Every call is a row: when, which agent, the action (for example `tool:tail_log`), the server, and the result (allowed, approved, denied or failed). The newest are first.

Each entry is encrypted on its own and carries a hash of the one before it. If an entry was changed, or one was removed from the middle, the window says the log was changed outside ShellLeap. Deleting the newest entries is not caught. See [how the log is protected](/docs/agents/activity-log/#how-it-is-protected).

## Stop it

- **Stop all agents** (footer) disconnects every agent until you click **Resume**.
- **Revoke** on one agent's card cuts that agent off and its token stops working.
- **Locking ShellLeap** stops every call and closes the agents' server connections. Agents work again after you unlock.

A command already running on a server or in your terminal tab can keep running after any of these. See [Giving more access](/docs/agents/access-levels/#giving-more-access).

## What ShellLeap does, and what it doesn't

**ShellLeap enforces:**

- The agent holds a token for ShellLeap, not a password or key for your servers. No tool reads saved passwords or keys out of the vault, but a command the agent runs can print a secret.
- The bridge that Claude Code starts talks to ShellLeap over a local connection, not over the network. On Linux and macOS that is a socket inside a folder only your user can open, and the bridge refuses to send its token to a socket in a folder that belongs to another user. On Windows it is a named pipe, and that folder check does not apply.
- Every tool call goes through the same checks before it runs: ShellLeap unlocked, the agent still allowed, a call limit, the server's level. What comes back is redacted and capped at 256 KB, and ShellLeap writes the call to the activity log, which [can have gaps](/docs/agents/activity-log/).
- A server's key that ShellLeap hasn't seen needs you to click **Trust and connect**. The agent can never accept a key for itself.
- Agents can't type in a terminal that forwards your SSH agent to the server.

**ShellLeap does not:**

- **Stop an agent from printing a secret it can't recognise.** With **Full control**, an agent can run any command as the login it uses, including one that prints a file. ShellLeap replaces the secrets it recognises, not every secret. Even at **Read only**, the agent sees whatever your logs contain. Use a low-privilege **Agent login**, and **Read only** or **Ask before changes** where it matters.
- **Control what Claude Code does outside ShellLeap.** If Claude Code can also run `ssh` in its own shell with your keys or your SSH agent, ShellLeap's levels don't apply to that. Claude Code has its own permission rules, which can deny commands such as `ssh`; see [its permissions page](https://code.claude.com/docs/en/permissions). That page also says such a rule "isn't a security boundary around the program", so don't rely on it alone.
- **Work while ShellLeap is closed or locked.** The agent gets an error telling it to ask you to open and unlock ShellLeap.
- **Type into local terminals on Windows.** Reading them works.

## If it doesn't work

| What Claude Code reports | What to do |
| --- | --- |
| "ShellLeap isn’t running, or agent access is off. Open ShellLeap and unlock it, then try again." | Open ShellLeap, unlock it, and check **Allow agents** is on. |
| "ShellLeap bridge is missing SHELLLEAP_TOKEN or SHELLLEAP_SOCKET. Copy the setup again from ShellLeap → Settings → AI and agents." | The `claude mcp add` command was changed or cut short. Pair again and copy it whole. |
| "ShellLeap is locked." | Unlock ShellLeap. The agent can try again. |
| "This agent’s access was revoked in ShellLeap. Pair it again in ShellLeap → Settings → AI and agents." | Pair it again. |

More messages are in [Troubleshooting](/docs/reference/troubleshooting/#agents).
