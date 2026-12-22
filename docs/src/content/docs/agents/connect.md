---
title: Connect an agent
description: Pair Claude Code or another MCP client with ShellLeap so it can use your saved servers.
---

Coding agents such as Claude Code can use your saved servers through ShellLeap. ShellLeap acts as an MCP server on your own computer. The agent asks ShellLeap to do things; ShellLeap holds the passwords and keys, checks what the agent may do, and asks you when it needs to.

<video controls muted loop playsinline preload="none" width="1400" height="902" poster="/docs/media/shellleap-agent-full-control-poster.webp" aria-label="Recording: Claude Code, paired as an agent with Full control on web-01, types ls -la /srv/old-release into the open web-01 terminal, deletes /srv/old-release without any window, and lists /srv to show it is gone. Then Settings, AI and agents, Activity log lists each step: tool:send_to_terminal, tool:delete and agent:approval no window (Full control)."><source src="/docs/media/shellleap-agent-full-control.mp4" type="video/mp4"></video>

## Turn on agents

1. Open **Settings → AI and agents** and scroll to **Agents**.
2. Turn on **Allow agents**. It asks for your master password.

Agents are off until you turn them on. You don't need an AI provider for agents: the agent brings its own model.

## Pair an agent

1. Click **Pair an agent…**.
2. Give it a **Name**, such as "Claude Code on this laptop".
3. Choose what it may do on this computer and on each server. See [Access levels](/docs/agents/access-levels/). Anything left on **Ask me first**, and servers you add later, ask you the first time the agent needs them.
4. Type your **Master password** and click **Pair**.
5. If you gave it any access, a system window asks you to confirm the list: **Give "*name*" this access?**

The **Set up the agent** window then shows two ways to connect it:

- **Claude Code: run this in a terminal**: a `claude mcp add --transport stdio --scope user shellleap … -- …` command. Copy it and run it.
- **Other MCP clients: add this to their config**: an `mcpServers` JSON entry named `shellleap` for any MCP client that starts a stdio server.

:::caution
This is the only time the token is shown. Anyone with it can use what you allow this agent, while ShellLeap is open and unlocked. If it leaks, revoke the agent.
:::

## How the connection works

- The agent's MCP client starts a small bridge script with ShellLeap's own executable. ShellLeap keeps the bridge in its data folder, so the path survives updates.
- The bridge talks to ShellLeap over a local socket in a folder only your user can open (on Windows, a local named pipe). Nothing listens on the network.
- The bridge sends the agent's token first. Every call is then checked against that agent's access.
- Agents only work while ShellLeap is open and unlocked. When ShellLeap locks, agents are cut off until you unlock it.

## The agent's card

Each paired agent gets a card in **Settings → AI and agents**:

- its name and the start of its token;
- **Connected** while it is connected;
- its level on **This computer** and on each saved server, which you can change at any time;
- **Revoke**.

## Stop and revoke

- **Stop all agents** disconnects every agent and refuses new connections until you click **Resume**. Resuming asks in a system window.
- **Revoke** disconnects one agent now, and its token stops working. To use it again you pair it again. Revoked agents are listed under **Revoked agents**, where **Remove** clears them.

Both also stop what agents have under way. Two things can keep running: a command on a server with OpenSSH older than 7.9, and a command typed in your own terminal tab. See [Giving more access](/docs/agents/access-levels/#giving-more-access).

## What an agent can do

ShellLeap gives agents a set of tools. Which ones work depends on the [access level](/docs/agents/access-levels/) for each server.

- **Hosts and settings**: list hosts, groups, port forwards and snippets, and check if a host is reachable. No credentials are ever included.
- **Reading**: list folders, read files, search for files, follow logs, see system info, processes, service status and Docker containers, and run read-only commands.
- **Your terminals**: read your open terminal tabs and type in them.
- **Changes**: run commands and snippets, write, move, chmod and delete files, upload and download, and open port forwards.

Files whose name or folder shows they can hold secrets, such as private keys and `.env` files, are refused when an agent asks to read them. A copy under an unrelated name or inside an archive isn't recognised, and a command you approve can still print them. Secrets ShellLeap recognises in other output come back as `[REDACTED]`.

Agents can't type in a terminal that forwards your SSH agent (your keys) to the server.
