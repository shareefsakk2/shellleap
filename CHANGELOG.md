# Changelog

Notes for the newest version are on the [latest release](https://github.com/shareefsakk2/shellleap/releases/latest).

**If you keep passwords in snippets and used the lock in 1.2.6 or earlier, consider changing them.** Snippets could be left unencrypted on your disk; see 1.2.7 below.

**If you uploaded or edited files over SFTP with 1.2.6 or earlier, check their permissions.** Other users of the server could read or change them, and updating doesn't repair that; see 1.2.7 below.

**If you used Edit remote on Linux with 1.2.6 or earlier, check those files.** Your saves did not reach the server; see 1.2.7 below.

**If you used Edit remote with 1.2.6 or earlier on two files with the same name, check the one you opened first.** Its contents could be replaced by the other file; see 1.2.7 below.

**If you use agents or AI tasks, use 1.2.7 or later.** In 1.1.0 to 1.2.5, Read only and the checks that keep secret files from agents and AI had gaps; 1.2.6 fixes the ones we found. In 1.1.0 to 1.2.6, another program running under your account could change agent and AI settings; see 1.2.7 below.

## 1.2.7

### Security

- **Locking no longer leaves snippets or the names of servers and tabs unencrypted.** This can happen in versions up to 1.2.6: if you save a snippet or change tabs in the moment ShellLeap locks, all your snippets, or the names of your servers and tabs, can be left unencrypted on your disk, and they can stay readable after the next unlock. Only your own user account on that computer can read these files. Your login passwords, keys and AI keys were not affected. 1.2.7 stops this, and encrypts such files when you first unlock it. **If you keep passwords in snippets and used the lock, consider changing them:** a backup of your computer can still hold a readable copy.
- **Agent and AI settings must be encrypted.** ShellLeap doesn't use agent or AI settings that aren't encrypted. It keeps agents and AI off, tells you, and keeps the file for you to look at. Your servers, terminals and files work as before.
- **Servers saved by ShellLeap 0.1 are encrypted when you unlock.** If you had set up agents or AI, you choose their access again.
- **Stricter check of encrypted settings.** ShellLeap refuses a settings file whose check value was shortened.

### Fixed

- **Replacing a file over SFTP no longer risks the old one.** In versions up to 1.2.6, cancelling a transfer that replaced a file could delete the original, and a dropped connection could leave a cut-off file. ShellLeap now puts the new file in place only once all of it has arrived. Where a server, folder or file doesn't allow that, it asks before it writes straight over the old file. This also covers **Edit remote** and AI edits.
- **Files keep their permissions when you replace them.** Versions up to 1.2.6 set the permissions of files you uploaded, saved with **Edit remote** or let the AI edit to `666`, even for private files, so other users of the server could read or change them. **1.2.7 doesn't repair such files.** Check private files, keys and `authorized_keys`, and close them again, for example with `chmod 600`. A file an agent uploads over an old one now keeps that file's permissions too.
- **Edit remote works on Linux.** In versions up to 1.2.6, saving a file that you had opened with **Edit remote** did not send it back to the server on Linux, and ShellLeap didn't say so. Now ShellLeap uploads your saves while the tab is connected, and tells you if the connection is down. It sends a save made while it is locked once the tab is connected again. **Keep the tab connected until you have finished editing, and wait for “Synced:” before you close it.** To go on later, open the file again. If you relied on it, check those files on the server. Your edits may exist only on your computer, in `/tmp`, which is usually cleared at a restart.
- **Edit remote no longer overwrites one file with another of the same name.** This fault in versions up to 1.2.6 could lose data. If you opened `config.php` from one folder and then `config.php` from another in the same SFTP tab, the second file could replace the first one on the server, even if you saved nothing. Now each file has its own copy on your computer. **1.2.7 doesn't repair such files:** if you did this, check the first file.
- **Edit remote no longer deletes edits that were not uploaded without asking.** In versions up to 1.2.6, opening the file again replaced them with the server's file, without a word. Now ShellLeap asks first, also after you restarted it, if you open the file in the same tab. A restart of the computer can still delete such edits.
- **Edit remote asks before it replaces someone else's change, or yours from another tab.** In versions up to 1.2.6, if a file was changed on the server after you opened it, or was open in two tabs, the later save replaced the earlier one without a word. Now ShellLeap compares the contents of files up to 128 KB, and keeps track of saves from its own tabs with the same server address and login for files of any size. **For files above 128 KB,** a change by someone else that keeps the size and comes within the same second can still go unnoticed.
- **Edit remote warns you before later saves stop reaching the server.** In versions up to 1.2.6, if you closed the tab, disconnected or quit while a file was still open in your editor, later saves stayed on your computer, and ShellLeap didn't say so. Now it names the files and asks first, if **Confirm before closing** is on. If you save after closing the tab or disconnecting, it tells you once and shows where your copy is. After you quit, it can't tell you.
- **Edit remote no longer sends mixed or cut-off files** when you save again during an upload, or open the same file twice.
- **Edit remote also notices saves that macOS doesn't report.** In versions up to 1.2.6, ShellLeap relied on the system to report each save. On a Mac, a save made just as this or another file was opened or closed with **Edit remote** could go unnoticed. It was then not uploaded, and ShellLeap didn't say so. Now ShellLeap also looks at the open files itself, twice a second. An automated test on a Mac led us to this; we haven't tried it in the running app on a Mac.
- **Locking also ends SFTP connections that are still being made.** Before, such a connection could finish and stay open while ShellLeap was locked.
- **No spelling dictionary from Google.** On Linux and Windows, ShellLeap downloaded a spelling dictionary from Google when it first started. It no longer does, so misspelled words are no longer underlined in red there, for example in the AI boxes. A dictionary that was already downloaded stays, unused.
- **Stopping a command works on older servers.** Servers with OpenSSH older than 7.9, such as Ubuntu 18.04, ignore the request to end a command, so it ran on. ShellLeap now ends it itself. If it can't confirm that, it still tells you.
- **No agent changes without a record.** If the activity log can't be written, for example because the disk is full, agents and AI tasks can't change anything until it can. They can still read.
- **Lowered access isn't lost.** If a lower access level can't be saved, ShellLeap tries again every minute and when it closes, and asks before closing if it could not even keep a note of it.
- **Lowered access comes back after a forced stop.** If that change isn't saved when ShellLeap is ended by force or the power fails, the next start uses the lower level where ShellLeap could keep a note of it, and names the agent and server. A disk that can only be read can still prevent this.
- **PuTTY keys work as they are.** Ed25519, RSA and ECDSA keys in `.ppk` files, including the version 3 files that PuTTYgen saves by default, work with or without a passphrase. Before, only RSA keys in version 2 files did. If a key can't be used, ShellLeap says why. DSA and Ed448 keys are not supported.
- **Saved servers and keys are safer if the power fails.** ShellLeap replaced the old file with the new one without waiting until the new one was really on the disk. On some systems, a power failure or crash right after a save could leave an empty file. Now ShellLeap waits, and keeps the old file if the new one can't be written. We tested this with a simulated power failure.
- **AI keys and agent settings are kept when their file can't be read.** Before, ShellLeap could replace them with empty settings. Now it leaves the file alone and tells you. It also tells you when your saved servers, keys, snippets or tabs can't be read, instead of only showing an empty list.
- **Your master password opens the vault in two cases where it didn't.** It now works also when ShellLeap can't save it in the system keychain, and a first setup that was interrupted can be done again. Before, both could keep you out, although your saved servers were still there.
- **The AppImage tells you when Linux blocks its sandbox.** On Ubuntu 24.04 and later it used to end without a word. Now it says so and points to the .deb, which works there.
- **The AppImage's menu entry no longer turns the sandbox off.** Tools that add an AppImage to your menu could use that entry and start ShellLeap without this protection. If you added an earlier AppImage to your menu with such a tool, add the new one again.
- **The .deb asks for three libraries it needs,** libgbm1, libasound2 and libx11-xcb1, so it also starts on very small systems.
- **A clearer text when you set your master password.** It says that saved hosts, passwords and pasted keys are encrypted, and that ShellLeap asks for the password again after it locks.
- **More careful texts about AI and agents.** Settings, sign-in windows and the tool descriptions that agents read promised too much in places. They now say that ShellLeap can miss a secret, that a command an agent runs can print one, that the activity log can have gaps, and that changes run without asking at Full control. What AI and agents may do has not changed through this.

### Known limits

- **If the saved Agent login of a server was deleted from the Keychain, an agent can connect with your own login,** so check that it still exists.

## 1.2.6

Read only for agents and AI tasks is much stricter, more secret files are kept from them, lowering access stops work that had started, and local terminals open again on Ubuntu 24.04, Debian 12 and Debian 13. Details, including the commands that no longer run at Read only: [1.2.6 release notes](https://github.com/shareefsakk2/shellleap/releases/tag/v1.2.6).

## 1.2.5

### Fixed

- **Many agent sessions at once.** An agent could hold only 4 connections, so a fifth Claude or Codex session using the same agent was refused with "already has 4 connections open". That limit is gone; up to 50 connections are allowed in total.

## 1.2.4

### Fixed

- **Agents see the real local file path in upload and download results.** Long paths were mistaken for keys and shown as `[REDACTED]`. Keys inside a path are still hidden where ShellLeap recognises them.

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

- A free question about a terminal now hides secrets that ShellLeap recognises the same way as other terminal requests, including ones split across two lines.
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
  - "Local models only" refuses every provider that isn't on this computer. A program on this computer, such as a local model server with a cloud model, can still pass a request on.
  - "Show each request first" lets you read exactly what will be sent before you press Send.
  - Requests and agent actions are written to an encrypted, chained Activity log. The log can have gaps, for example when the disk is full.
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
