<img src="landing-page/public/logo.png" alt="" width="64" height="64">

# ShellLeap

A free, open-source (GPL v3) SSH and SFTP client for Linux, Windows and Mac. No account, no cloud sync: your hosts and keys stay on your computer, encrypted with a master password.

Download it from [shellleap.com](https://shellleap.com) or the [releases page](https://github.com/shareefsakk2/shellleap/releases).

![ShellLeap with several SSH tabs open](landing-page/public/shots/shellleap-ssh-client-tabs-light.webp)

## What it does

- **Saved hosts.** Keep your servers in groups, search them, and open an SSH terminal or an SFTP browser from the same entry.
- **Tabs that survive.** Sessions keep running when you switch tabs or pages. Reorder tabs by dragging them, duplicate one, or reopen it as SFTP from the right-click menu.
- **Two-pane SFTP.** Your computer on one side, the server on the other. Transfers show their progress, and each host can open in its own default folder.
- **Command palette and quick connect.** Press Ctrl+Shift+P to open a host, switch tabs or run a command by typing a few letters. Type `user@server` to connect to a new one.
- **Split panes.** Two terminals in one tab, side by side or stacked. Type in both at once when you need to run the same thing on two servers.
- **Snippets.** Save commands you run often and run them in the current terminal.
- **Local terminal.** A shell on your own computer, in a tab next to your servers.
- **Keyword highlighting.** Errors, warnings and IP addresses stand out in plain log output. Full-screen programs like vim are left alone.
- **Host key checks and two-step logins.** You confirm a server's key the first time, and are warned if it changes. One-time codes and other login questions are asked in the app.
- **Import and backup.** Add hosts from `~/.ssh/config`, and move everything to another computer in one encrypted file.
- **Keychain.** Store a password or SSH key once and use it on as many hosts as you like. Change it in one place.
- **Jump hosts and port forwarding.** Reach a server through a bastion, and forward local ports to databases and other internal services.
- **Encrypted vault.** Hosts and credentials are stored with AES-256-GCM under your master password. On a desktop with a system keychain, the password is remembered so you aren't asked at every start.

The Mac build is for Apple silicon only. For Windows there's an installer (`.exe`), and for Linux a `.deb` and an AppImage.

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

Versions 1.0.0 and 1.0.1 were released under the PolyForm Shield License 1.0.0, and version 0.1.3 and earlier with an MIT notice; those copies keep the licence they were released with. Third-party libraries keep their own licences.
