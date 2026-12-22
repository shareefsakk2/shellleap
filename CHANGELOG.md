# Changelog

Notes for the newest version are on the [latest release](https://github.com/shareefsakk2/shellleap/releases/latest).

**If you use agents or AI tasks, use 1.2.6 or later.** In 1.1.0 to 1.2.5, Read only and the checks that keep secret files from agents and AI had gaps. 1.2.6 fixes the ones we found; see the [1.2.6 release notes](https://github.com/shareefsakk2/shellleap/releases/tag/v1.2.6).

## 1.2.5

### Fixed

- **Many agent sessions at once.** An agent could hold only 4 connections, so a fifth Claude or Codex session using the same agent was refused with "already has 4 connections open". That limit is gone; up to 50 connections are allowed in total.

## 1.2.4

### Fixed

- **Agents see the real local file path in upload and download results.** Long paths were mistaken for keys and shown as `[REDACTED]`. Keys inside a path are still hidden.

## 1.2.3

### New

- **Live agent activity.** The footer has an **Activity** button next to Stop all. It opens a panel showing what agents are doing now, which requests are waiting for you, and what finished, with timings and refusal reasons.
- **Agents can find servers you haven't decided on.** They're listed by name as "not decided", along with any open tabs on them. Using one asks you once: Keep off, Read only or Ask before changes.
- **Logins that need typing no longer stop agents.** A password or one-time code is asked in ShellLeap, naming the agent. What you type goes to the server only.

### Changed

- **Production is only what you mark.** A group named "prod" or "production" no longer marks its hosts. Turn on **Production** on each host that needs it.
- **Clearer answers for agents.** A refused change now says whether you clicked Deny, nobody answered within 2 minutes, or too many questions were waiting.

### Fixed

- The Claude Code setup command now works as pasted. The server name came after the `--env` options and was read as one of them.
- The "An agent wants to use a server" window shows the port when it isn't 22.

## 1.2.2

### Fixed

- **Agents no longer stop at a server ShellLeap hasn't seen before.** ShellLeap now shows a "Trust this server?" window with the key's fingerprint, and the agent's request waits for your answer. You no longer have to connect to the host yourself first. A server whose key has changed is still refused.
- **Host cards show the full server name.** Long names wrap instead of being cut off.

## 1.2.1

### New

- **AI tasks in local terminal tabs** on Linux and macOS. On your own computer a task always asks before any change; commands that only read run on their own, and destructive ones get the danger warning.
- **Agents can use your local terminal**: a new "This computer" access level for each agent, next to the per-server ones. The first time an agent asks, you choose Keep off, Read only or Ask before changes; Full control is only set in Settings. Only the terminal tools reach local tabs, never files, SFTP or forwards. Actions are in the activity log as "This computer".

### Known limits

- On Windows, AI tasks and agents can't type into local terminals yet. They still work over SSH.

## 1.2.0

### New

- **AI chat**: one chat per terminal for questions, summaries, explanations and AI tasks, with follow-ups. It opens empty with suggestions to click, and sends nothing until you choose. Open it from the round AI button or the chat button in the AI bar.
- **AI tasks run in the chat.** You see each command and its output, and can ask about the result or continue the task afterwards. Follow-up questions include what the task ran and found.
- **The AI bar is always ready**: with AI on, each terminal opens with the bar at the bottom while your terminal keeps focus. Press Ctrl+I to type in it, Tab to switch between Command and Task, Esc to go back to the terminal. Only its X closes it.
- AI answers show bold text, lists and headings properly.

### Improved

- AI tasks wait for long, silent commands such as `find` or `du | sort` (up to 5 minutes) instead of stopping after 20 seconds.
- An AI task never types into a terminal that is still busy with an earlier command, or that is asking a question.
- When an agent's file write or download fails, it gets the real reason, such as "Permission denied".
- The floating AI button opens the chat instead of sending a summary request straight away.

### Fixed

- A free question about a terminal now hides secrets the same way as other terminal requests, including ones split across two lines.
- Cleaner code throughout: fewer silenced errors and warnings, real types instead of casts.

## 1.1.2

### New

- **About** in Settings: your version, update checks, and links to the website, release notes, source code and issue tracker. Update options moved here from Behavior.

### Fixed

- Icons in buttons now sit level with their labels.
- The search box on the Hosts page is the same height as the buttons beside it, and its / shortcut hint sits at the right edge.

## 1.1.0

ShellLeap 1.1 adds optional AI help, using your own API key or a model on your own computer. It also lets coding agents such as Claude Code use your saved servers without being given their passwords or keys. AI is off until you turn it on.

### New

- **Ctrl+I in a terminal.** Describe what you want, and the command is typed at your prompt. Nothing runs until you press Enter. The bar stays open, and your text stays visible while the model works. Once the command is inserted, the text is cleared, ready for the next request.
- **Explain and summarise.** Right-click in a terminal to explain the selected text or summarise recent output. In SFTP, ask about a file.
- **AI tasks.** In an SSH tab, hand over a task like "find out why nginx won't start". The model runs one command at a time in your tab and shows each one in the task panel. Each command's output goes to your AI provider so it can choose the next step.
  - You choose per server what AI tasks may do: **Off**, **Read only**, **Ask before changes** or **Full control**. The first task on a server asks you, and your answer is saved. Change it any time in Settings → AI and agents.
  - Ask before changes runs read-only commands straight away. Anything else opens a window first, in red if it can't be undone.
  - Full control runs everything without asking and needs your master password.
- **Knows the system it's on.** Requests say whether the server runs Linux, macOS, BSD or Windows, detected when you connect. On your own computer, they name the OS and its shell. Commands come out right for the shell you're in.
- **Agents (MCP).** Pair Claude Code or another MCP client in Settings → AI and agents.
  - For each agent you make one choice per server: **Off**, **Read only**, **Ask before changes** or **Full control**. You can choose when you pair it, and change it on the agent's card.
  - A server you haven't decided on is hidden (since 1.2.3 it is listed by name only). The first time the agent asks for it, a window lets you choose Keep off, Read only or Ask before changes, and your answer is saved. Production servers are never offered this way.
  - Ask before changes opens a window for every change, in red if it can't be undone. Full control makes changes without asking, and needs your master password.
  - Production servers need your master password for anything but Off.
  - Files whose names show they can hold secrets, such as private keys and `.env` files, were meant to be refused. Some could still be read; this was fixed in 1.2.6.
- **Providers.** Anthropic, any OpenAI-compatible server (with an OpenRouter preset), or a model on this computer. Keys are stored encrypted with your master password, and the window never sees them again.
- **Privacy.** Saved passwords and keys, and tokens ShellLeap recognises, are replaced with [REDACTED] before anything is sent.
  - "Local models only" refuses every provider that isn't on this computer.
  - "Show each request first" lets you read exactly what will be sent before you press Send.
  - Requests and agent actions are written to an encrypted, chained Activity log.
- **Update notice.** Once a day ShellLeap asks GitHub for the latest release and tells you when there's a newer one. You can turn this off, or check by hand, under Settings → Behavior → Updates.

- **Lock.** Lock ShellLeap from the sidebar, with Ctrl+Shift+L, or in Settings → Security. Locking closes your sessions, and ShellLeap stays locked until you type your master password, even after a restart.
  - It can lock itself after 5 minutes to an hour without use (15 minutes by default, or Never). It waits while a session is still printing output or a file is transferring.
  - It can also lock when your computer locks or goes to sleep.

### Improved

- A roomier sidebar with a search button, counts for hosts, keys and snippets, and each open session's address.
- ShellLeap runs as a single copy. Opening it again brings the open window to the front instead of starting a second one.
- New page transitions, an updated unlock screen, and a theme that can follow your system.

## 1.0.2

ShellLeap is now open source under the GNU General Public License v3.0 or later. You can use it anywhere, read and change the code, and share it, as long as changed versions you distribute stay open source too.

The app itself is the same as 1.0.1. 1.0.0 and 1.0.1 keep the licence they were released with.

## 1.0.1

### Improved

- Dragging files in an SFTP tab now shows what you're carrying: a label with the file name (or the number of files) follows the pointer.
- The pane you drag onto is outlined and says where the files will go, for example "Drop to upload to /home/you/app". Dropping is refused on the pane the files came from.
- The empty Sessions screen fits small windows: it scrolls instead of being cut off, the buttons wrap, and long host names no longer push the address off the edge.

## 1.0.0

ShellLeap 1.0 is a big step up from 0.1.3. The app has a new look, it is faster to get around with the keyboard, and long sessions no longer slow it down.

### New

- **Command palette.** Press Ctrl+Shift+P (or Ctrl+K outside a terminal) to open a host, switch tabs, run a snippet, split the screen or go to any page by typing a few letters.
- **Quick connect.** Type `user@server` or `user@server:2222` in the palette and press Enter. The host is saved so you can open it again later.
- **Split panes.** Put two terminals side by side or one above the other, in the same tab. Turn on "Type in both panes" to send what you type to both.
- **Snippets.** Save the commands you run often and run them in the current terminal from the Snippets page or the palette.
- **Local terminal.** Open a shell on your own computer in a tab, next to your servers.
- **Keyword highlighting.** Words like error, failed, warning and ok, and IP addresses, are coloured in output that has no colour of its own. Full-screen programs like vim are left alone. You can turn it off in Settings.
- **Host key check.** The first time you connect to a server, ShellLeap shows its fingerprint and asks you to trust it. If the key changes later, you are warned before anything is sent. Trusted keys are listed on the Keychain page.
- **Two-step logins.** Servers that ask for a one-time code or extra questions now work. The question is shown in the app and you answer it there.
- **Fewer password prompts.** If a host has no saved password, ShellLeap remembers the one you type until you close the app, so splitting or reopening a tab doesn't ask again. It is never written to disk.
- **Import from ~/.ssh/config.** Add the hosts you already have in your SSH config in one go.
- **Backup.** Export your hosts, groups and keychain to one encrypted file, and import it on another computer. Importing only adds; it never changes or removes what you have.

### Improved

- A new, calmer design across every page, with clearer forms and dialogs.
- Long-running sessions with a lot of output no longer make the app hang.
- Session logs are named with the local date and time.
- If ShellLeap cannot save a change to disk, it now tells you instead of losing it quietly.
- The default terminal font now works on Linux as well as Windows and macOS.
- The installers are much smaller: the Linux AppImage went from 337 MB to 119 MB.
- The Windows release has one installer, `ShellLeap-Setup-1.0.0.exe`, instead of two.

### Fixed

- Saving a snippet sometimes did nothing.
- Moving between pages in the installed app reloaded the whole window.
- Local terminal tabs were labelled as SFTP in the sidebar.
