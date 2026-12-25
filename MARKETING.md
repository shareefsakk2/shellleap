# ShellLeap: listings and links

Where ShellLeap is listed, and the facts to use when describing it.

## Describing ShellLeap

Use these facts, in plain words. Mention only features in a released version.

- **What it is:** a free, open-source (GPL-3.0-or-later) SSH and SFTP client for Linux, Windows and macOS. The macOS build is for Apple silicon only.
- **Hosts:** saved hosts in groups, a command palette to connect, tabs and split panes, a local terminal, snippets, and import from `~/.ssh/config`.
- **Files:** a two-pane SFTP browser. Drag files between your computer and the server.
- **Connections:** jump hosts; local, remote and SOCKS port forwarding; key files, the SSH agent, agent forwarding and one-time codes; host key checks.
- **Storage:** no account and no sync. Saved hosts, passwords and pasted keys sit in a local vault encrypted with AES-256-GCM under a master password; key files stay where they are. To move to another computer, use an encrypted backup file.
- **AI:** optional and off by default. Use your own Anthropic or OpenAI-compatible key, or a local model (Ollama, LM Studio, llama.cpp). Secrets that ShellLeap recognises are taken out before anything is sent (it can't recognise every secret), and a "Local models only" switch is available.
- **Agents:** ShellLeap runs a local MCP server, so agents such as Claude Code can work on saved servers. ShellLeap makes the SSH connection. Don't write that agents never see, get or receive passwords or keys: a command an agent runs can print a secret.
  - Access is set per agent and per server: Off, Read only, Ask before changes or Full control.
  - Servers marked Production are off for agents unless you choose otherwise.
  - Read only is a safeguard, not a guarantee.
  - Actions are recorded in an encrypted activity log, which can have gaps.

## Links

- Website: https://shellleap.com/
- Docs: https://shellleap.com/docs/
- Source and releases: https://github.com/shareefsakk2/shellleap
- Comparison pages: [Termius](https://shellleap.com/termius-alternative/), [PuTTY and WinSCP](https://shellleap.com/putty-alternative/), [MCP server for SSH](https://shellleap.com/ssh-mcp-server/)

## Listings

| Where | Status |
| --- | --- |
| [awesome-mac](https://github.com/jaywcjlove/awesome-mac) | Listed |
| [AlternativeTo](https://alternativeto.net/software/shellleap/) | Submitted, in review |
| [awesome-terminals](https://github.com/cdleon/awesome-terminals) | Pull request open |
| [open-source-mac-os-apps](https://github.com/serhii-londar/open-source-mac-os-apps) | Pull request open |
| [winget](https://github.com/microsoft/winget-pkgs) | Pull request open |
| [opensourcealternative.to](https://opensourcealternative.to/project/shellleap) | Submitted, in review |

## Rules for any post or listing

- Read the site's or list's own rules first, and follow their format.
- No made-up ratings, reviews, testimonials or download numbers.
- Don't ask anyone to upvote or star.
- Write it in your own words, and answer questions yourself.
