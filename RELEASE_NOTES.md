# ShellLeap 1.0.2

ShellLeap is now open source under the GNU General Public License v3.0 or later. You can use it anywhere, read and change the code, and share it, as long as changed versions you distribute stay open source too.

The app itself is the same as 1.0.1. 1.0.0 and 1.0.1 keep the licence they were released with.

# ShellLeap 1.0.1

## Improved

- Dragging files in an SFTP tab now shows what you're carrying: a label with the file name (or the number of files) follows the pointer.
- The pane you drag onto is outlined and says where the files will go, for example "Drop to upload to /home/you/app". Dropping is refused on the pane the files came from.
- The empty Sessions screen fits small windows: it scrolls instead of being cut off, the buttons wrap, and long host names no longer push the address off the edge.

# ShellLeap 1.0.0

ShellLeap 1.0 is a big step up from 0.1.3. The app has a new look, it is faster to get around with the keyboard, and long sessions no longer slow it down.

## New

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

## Improved

- A new, calmer design across every page, with clearer forms and dialogs.
- Long-running sessions with a lot of output no longer make the app hang.
- Session logs are named with the local date and time.
- If ShellLeap cannot save a change to disk, it now tells you instead of losing it quietly.
- The default terminal font now works on Linux as well as Windows and macOS.
- The installers are much smaller: the Linux AppImage went from 337 MB to 119 MB.
- The Windows release has one installer, `ShellLeap-Setup-1.0.0.exe`, instead of two.

## Fixed

- Saving a snippet sometimes did nothing.
- Moving between pages in the installed app reloaded the whole window.
- Local terminal tabs were labelled as SFTP in the sidebar.

## Install

- **Windows:** run `ShellLeap-Setup-1.0.0.exe`.
- **macOS:** open the `.dmg` and drag ShellLeap to Applications.
- **Linux:** `sudo apt install ./shell-leap_1.0.0_amd64.deb`, or run the AppImage.

