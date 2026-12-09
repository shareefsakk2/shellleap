<img src="landing-page/public/logo.png" alt="" width="64" height="64">

# ShellLeap

A free SSH and SFTP client for Linux, Windows and Mac. No account, no cloud sync: your hosts and keys stay on your computer, encrypted with a master password.

Download it from [shellleap.com](https://shellleap.com) or the [releases page](https://github.com/shareefsakk2/shellleap/releases).

![ShellLeap with several SSH tabs open](landing-page/public/shots/shellleap-ssh-client-tabs-light.webp)

## What it does

- **Saved hosts.** Keep your servers in groups, search them, and open an SSH terminal or an SFTP browser from the same entry.
- **Tabs that survive.** Sessions keep running when you switch tabs or pages. Reorder tabs by dragging them, duplicate one, or reopen it as SFTP from the right-click menu.
- **Two-pane SFTP.** Your computer on one side, the server on the other. Transfers show their progress, and each host can open in its own default folder.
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

ShellLeap is source-available under the [PolyForm Shield License 1.0.0](LICENSE). You can use it for free, for any purpose, including at work. You can read the code, change it, and reuse parts of it. What you can't do is use it to build or sell a product that competes with ShellLeap, such as a rebranded or hosted SSH client.

Version 0.1.3 and earlier were published with an MIT notice, and those copies stay under MIT. Third-party libraries keep their own licences.
