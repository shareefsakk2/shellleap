<img src="landing-page/public/logo.png" alt="" width="64" height="64">

# ShellLeap

A free, open-source (GPL v3) SSH and SFTP client for Linux, Windows and Mac. No account, no cloud sync: your hosts and keys stay on your computer. Saved hosts, passwords and pasted keys are encrypted with a master password.

Download it from [shellleap.com](https://shellleap.com/#download) or the [releases page](https://github.com/shareefsakk2/shellleap/releases/latest):

| System | File |
| --- | --- |
| Debian, Ubuntu and their relatives, 64-bit Intel or AMD | `.deb` |
| Other Linux distributions, 64-bit Intel or AMD | `.AppImage`. Needs FUSE 2. Doesn't start on Ubuntu 24.04 or later: [use the `.deb`](https://shellleap.com/docs/getting-started/install/#the-appimage-on-ubuntu) |
| Windows, 64-bit | `ShellLeap-Setup-….exe` |
| Mac, Apple silicon only | `.dmg` |

The Windows installer isn't signed and the Mac app isn't notarized by Apple, so your system may warn you the first time. What to click on [Windows](https://shellleap.com/docs/getting-started/install/#first-launch-on-windows) and on a [Mac](https://shellleap.com/docs/getting-started/install/#first-launch-on-a-mac), and [how to check your download](https://shellleap.com/docs/getting-started/install/#check-your-download).

AI and agents are off until you turn them on. Without them, ShellLeap is an ordinary SSH and SFTP client.

![ShellLeap with an SFTP tab open on web-01: local files on the left, server files on the right, and a terminal below](landing-page/public/media/shellleap-ssh-sftp-client.webp)

**Why not Termius or Tabby?** Termius also runs on phones, and syncs between your devices on its paid plans. Tabby is a very configurable terminal with plugins, themes and serial ports. If you need those, use them. ShellLeap is for you if you want your servers kept on your own computer, with no account, and coding agents that can work on them, with access set per agent and per server. [Full comparison](https://shellleap.com/docs/compare/similar-tools/).

## What it does

- **Saved hosts.** Keep your servers in groups, search them, and open an SSH terminal or an SFTP browser from the same entry.
- **Tabs that survive.** Sessions keep running when you switch tabs or pages. Reorder tabs by dragging them, duplicate one, or reopen it as SFTP from the right-click menu.
- **Two-pane SFTP.** Your computer on one side, the server on the other. Transfers show their progress, and each host can open in its own default folder. If you still have version 1.2.6 or earlier, [update](https://github.com/shareefsakk2/shellleap/releases/latest) before you replace or edit files: those versions could lose a file or open it to other users of the server.
- **Command palette and quick connect.** Press Ctrl+Shift+P to open a host, switch tabs or run a command by typing a few letters. Type `user@server` to connect to a new one.
- **Split panes.** Two terminals in one tab, side by side or stacked. Type in both at once when you need to run the same thing on two servers.
- **Snippets.** Save commands you run often and run them in the current terminal.
- **Local terminal.** A shell on your own computer, in a tab next to your servers.
- **Keyword highlighting.** Errors, warnings and IP addresses stand out in plain log output. Full-screen programs like vim are left alone.
- **Host key checks and two-step logins.** You confirm a server's key the first time, and are warned if it changes. One-time codes and other login questions are asked in the app.
- **Import and backup.** Add hosts from `~/.ssh/config`, and move your hosts, passwords and keys to another computer in one encrypted file.
- **Keychain.** Store a password or SSH key once and use it on as many hosts as you like. Change it in one place.
- **Jump hosts and port forwarding.** Reach a server through a bastion, and forward local ports to databases and other internal services.
- **Encrypted vault.** Saved hosts, passwords and pasted keys are stored with AES-256-GCM under your master password. On a desktop with a system keychain, the password is remembered so you aren't asked at every start; after ShellLeap locks, you type it again. Settings and the list of trusted server keys are not encrypted.

## Use it from a coding agent (MCP)

ShellLeap has a built-in MCP server. A coding agent such as Claude Code can work on the servers you saved in ShellLeap, with access set per agent and per server.

The agent asks ShellLeap to do something, for example "read this log on web-01". ShellLeap opens the SSH connection with the credentials in its vault, does the work, and sends back only the result. The agent holds a token for ShellLeap, not for your servers. You don't need an AI provider in ShellLeap for this: the agent brings its own model.

### Connect an agent

1. Open **Settings → AI and agents** and turn on **Allow agents**. Agents are off until you do.
2. Click **Pair an agent**, name it, choose what it may do on each server, and confirm with your master password.
3. ShellLeap shows a `claude mcp add --transport stdio` command for Claude Code, and an `mcpServers` entry for any other MCP client that starts a stdio server. The token is shown once.

Agents only work while ShellLeap is open and unlocked. The agent's MCP client starts a small bridge script, and the bridge talks to ShellLeap over a local socket in a folder only your user can open (on Windows, a local named pipe). Nothing listens on the network. Step by step: [Connect an agent](https://shellleap.com/docs/agents/connect/).

### What you allow

You choose one level per agent and per server:

| Level | What the agent may do |
| --- | --- |
| Off | Can't see the server. |
| Read only | Reads files, logs and status, and runs a short list of read-only commands. |
| Ask before changes | Reads freely. Every change opens a window that shows the command or change, and waits for you. |
| Full control | Reads and changes anything without asking, deletes included. ShellLeap asks for your master password when you choose it. |

![The window ShellLeap opens at Ask before changes. It is titled Agent wants to make a change and says “Test client” wants to run this command on web-1, shows the full gzip command and the server address, and has the buttons Deny and Run once.](landing-page/public/media/shellleap-agent-approval-window.webp)

A server you haven't decided on is listed by name only. The first time the agent uses it, ShellLeap asks you. Production servers are never offered this way. Each agent also has its own level for the local terminal tabs on your computer.

On a server whose shell ShellLeap doesn't recognise as Linux, macOS or BSD, such as a Windows server, read-only commands and following a log are refused. Listing, reading and searching files still work.

**Read only is a safeguard, not a guarantee.** ShellLeap goes by the names of files and a short list of commands, and a file on the server can be swapped between the check and the read. For a server that matters, create an account on it that has only read permission, and only on what you're happy for the agent to see. Save the server a second time with that username, and give the agent only that host.

### Tools

ShellLeap exposes MCP tools only. Which ones work on a server depends on its level.

- **Hosts:** `list_hosts`, `get_host`, `list_groups`, `list_forwards`, `list_snippets`, `check_reachable`, `list_sessions`
- **Reading:** `list_dir`, `stat`, `read_file`, `search_files`, `tail_log`, `stream_log`, `read_stream`, `stop_stream`, `system_info`, `list_processes`, `service_status`, `list_containers`, `run_readonly`
- **Changing:** `run_command`, `run_snippet`, `write_file`, `mkdir`, `move`, `chmod`, `delete`, `upload`, `download`, `get_transfer_status`, `open_forward`, `close_forward`
- **Your terminal tabs:** `read_terminal`, `send_to_terminal`

### What stays protected

- Files whose name or folder shows they can hold secrets, such as private keys, `.env` files and credential files, are refused when an agent asks to read them. A copy under an unrelated name or inside an archive isn't recognised, and a command you approve can still print them.
- Saved passwords, keys, most of your hosts' environment values and known token formats are replaced with `[REDACTED]` in what the agent gets back. ShellLeap can't recognise every secret. With Full control an agent can run a command that prints a file, so use Read only or Ask before changes where that matters.
- A server whose host key ShellLeap hasn't seen asks you first ("Trust this server?"). The agent can't accept a key for itself.
- Agents can't type in a terminal tab that forwards your SSH agent.
- If nobody answers an approval window within 2 minutes, the change is refused.
- **Stop all agents** and **Revoke** cut agents off at once, though a command already running on a server or in your terminal tab [may run on](https://shellleap.com/docs/agents/access-levels/#giving-more-access). Actions are recorded in an encrypted, chained [activity log](https://shellleap.com/docs/agents/activity-log/).

### Limits

Files are read up to 1 MB and transferred up to 100 MB. A command times out after 60 seconds (30 for `run_readonly`). Up to 50 agent connections can be open at once. On Windows, agents can read local terminal tabs but can't type in them yet.

The levels cover what goes through ShellLeap. An agent that has its own terminal can still run `ssh` there, with any keys it finds on your computer, and ShellLeap can't stop that.

ShellLeap hasn't had an independent security review.

## Building it yourself

You need Node.js 20 or newer.

```bash
git clone https://github.com/shareefsakk2/shellleap.git
cd shellleap
npm install
npm run dev        # starts Next.js and opens the Electron window
```

To make an installer:

```bash
npm run build                       # static Next.js export + compiled Electron code
npx electron-builder build --linux  # or --win, or --mac (on a Mac)
```

The app is Electron with a Next.js front end. SSH and SFTP go through [ssh2](https://github.com/mscdex/ssh2) and [ssh2-sftp-client](https://github.com/theophilusx/ssh2-sftp-client), and the terminal is [xterm.js](https://xtermjs.org/). The website lives in `landing-page/`.

## Bugs and ideas

Open an [issue](https://github.com/shareefsakk2/shellleap/issues). Pull requests are welcome too. For anything bigger than a small fix, open an issue first so we can agree on the approach.

## Licence

ShellLeap is open source under the [GNU General Public License v3.0 or later](LICENSE). You can use it for free, for any purpose, including at work. You can read the code, change it and share it. If you distribute a changed version, you have to publish its source under the same licence.

Versions 1.0.0 and 1.0.1 were released under the PolyForm Shield License 1.0.0, and version 0.1.3 and earlier with an MIT notice; those copies keep the licence they were released with. Third-party libraries keep their own licences. The IBM Plex fonts in `public/fonts` are under the [SIL Open Font License 1.1](public/fonts/OFL.txt).
