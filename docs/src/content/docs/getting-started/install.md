---
title: Install
description: Download ShellLeap for Linux, Windows or macOS, and keep it up to date.
---

Download ShellLeap from [shellleap.com](https://shellleap.com/#download) or from the [releases page on GitHub](https://github.com/shareefsakk2/shellleap/releases/latest). Every release has these files:

| System | File | Notes |
| --- | --- | --- |
| Linux | `.deb` package | Debian, Ubuntu and their relatives, 64-bit Intel or AMD. The file to use on Ubuntu |
| Linux | AppImage | Other distributions, 64-bit Intel or AMD. [Doesn't start on Ubuntu 24.04 or later](#the-appimage-on-ubuntu) |
| Windows | Installer (`.exe`) | 64-bit Windows |
| macOS | Disk image (`.dmg`) | Apple silicon Macs only |

The Windows installer isn't signed with a publisher certificate, and the Mac app isn't signed with an Apple developer certificate or notarized by Apple, so those systems may warn you the first time. What the warnings mean and what to do is below, for [Windows](#first-launch-on-windows) and for [Mac](#first-launch-on-a-mac).

## Check your download

GitHub builds each release from the public source code and shows a SHA-256 checksum next to each installer on the [releases page](https://github.com/shareefsakk2/shellleap/releases/latest). Work out the checksum of the file you downloaded and compare the two:

```bash
sha256sum shell-leap_1.2.6_amd64.deb          # Linux
shasum -a 256 ShellLeap-1.2.6-arm64.dmg       # macOS
```

```powershell
Get-FileHash ShellLeap-Setup-1.2.6.exe        # Windows, in PowerShell
```

Capital and small letters don't matter. If the two differ in any other way, don't open the file: download it again.

A matching checksum means you have the same file that is on GitHub. It isn't a security review, and ShellLeap hasn't had an independent one. The code is [open to read](https://github.com/shareefsakk2/shellleap), and you can [build it yourself](#build-from-source).

## Linux

**.deb package.** Install it with apt, which also pulls in what it needs. Version 1.2.6 and earlier don't ask for two of the libraries. If such a version doesn't start on a very small system, run `sudo apt install libgbm1 libasound2t64` (on Ubuntu 22.04 and Debian 12: `sudo apt install libgbm1 libasound2`).

```bash
sudo apt install ./shell-leap_1.2.6_amd64.deb
```

Use the file name of the version you downloaded.

**AppImage.** For other distributions. On Ubuntu 24.04 or later, [use the `.deb`](#the-appimage-on-ubuntu). The AppImage needs FUSE 2 (`libfuse.so.2`), which some systems don't have by default. Make the file executable and run it:

```bash
chmod +x ShellLeap-*.AppImage
./ShellLeap-*.AppImage
```

### The AppImage on Ubuntu

The AppImage doesn't start on Ubuntu 24.04 or later. From version 1.2.7, a message says so and points you to the `.deb`. In older versions, nothing opens. Use the `.deb` there. Your saved servers stay, because both use the same folder.

ShellLeap needs Chromium's sandbox, which separates web content from your files and keys. Ubuntu blocks that sandbox for programs that nobody has given permission to use it. The `.deb` sets up the permission when you install it. An AppImage isn't installed, so it can't.

We tested version 1.2.6 on Ubuntu 26.04.1. For 24.04 we rely on [Ubuntu's release notes](https://documentation.ubuntu.com/release-notes/24.04/), which describe the same restriction. We haven't tested the AppImage on other distributions.

Please don't start ShellLeap with `--no-sandbox`: that removes the protection. If a tool adds the AppImage to your menu, check that the menu entry doesn't contain that option, because the entry inside the files up to 1.2.6 does. The 1.2.7 file's entry doesn't.

## Windows

Run `ShellLeap-Setup-<version>.exe`, for example `ShellLeap-Setup-1.2.6.exe`.

### First launch on Windows

The installer isn't signed with a publisher certificate. Windows can't tell you who made it, and Microsoft Defender SmartScreen warns about files it doesn't know yet. The warning doesn't say that something harmful was found. It doesn't say that the file is safe either.

1. [Check your download](#check-your-download) first. If the checksum differs, don't run the file.
2. Run the installer. If Windows shows **Windows protected your PC**, click **More info**, then **Run anyway**.
3. Follow the installer's steps.

The wording can differ a little between Windows versions. Your browser may also warn you about the download, for the same reason.

If there is no way to go on, the PC may be managed by an organisation that doesn't allow it: ask the people who manage it. On Windows 11, **Smart App Control** can also block apps that aren't signed, and it has no exception for a single app. Leave these protections switched on. ShellLeap isn't worth turning them off for.

Microsoft's own pages: [SmartScreen warnings](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) and [Smart App Control](https://support.microsoft.com/en-us/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003).

## macOS

Open the `.dmg` and drag ShellLeap to Applications. The Mac build is for Apple silicon only.

### First launch on a Mac

The Mac app isn't signed with an Apple developer certificate or notarized, so Apple hasn't checked it for malware. macOS says so and stops the app the first time you open it. The message doesn't say that malware was found. Apple advises against going past this message, unless you are certain that the app comes from a source you trust and hasn't been changed.

1. [Check your download](#check-your-download) first. If the checksum differs, don't open the file.
2. Open ShellLeap from Applications. When macOS says it can't check the app, close the message without moving the app to the Trash.
3. Open **System Settings → Privacy & Security** and scroll down to **Security**.
4. Click **Open Anyway**. The button is there for about an hour after you tried to open the app.
5. Confirm that you want to open it, and enter your login password if macOS asks for it.

The wording and the order can differ a little between macOS versions. This allows ShellLeap only, and your other security settings stay as they are. From then on, you open it like any other app.

Apple's own pages: [Safely open apps on your Mac](https://support.apple.com/en-us/102445) and [Open a Mac app from an unknown developer](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac).

## Only one copy runs

ShellLeap runs as a single copy. Opening it again brings the open window to the front instead of starting a second one.

## Updates

ShellLeap never updates itself. It tells you when a new version is out, and you download and install it yourself.

- Once a day, ShellLeap asks GitHub for the latest release. The request carries no identifier and no version number.
- From version 1.2.6, it does this by downloading a small file, `latest.json`, from the latest release. GitHub counts how many times that file is downloaded, which is how we see roughly how many copies of ShellLeap are in use. Nothing in it tells us who you are or which computer asked. Version 1.2.5 and earlier read GitHub's information about the latest release instead, and aren't counted this way.
- When a newer version is out, a notice says **ShellLeap *version* is available**, with three buttons: **Skip this version**, **What's new** and **Download**.
- **Download** opens the file for your system in your browser. If you run the AppImage, that is the AppImage; otherwise on Linux it is the `.deb`.
- Install the new file the same way as the first time. Your hosts, keys and settings stay.

The settings live in **Settings → About → Updates**:

- **Check for updates automatically**: on by default. Turn it off to stop the daily check.
- **Check for updates**: checks now. The row shows your version and when it last checked.

## Build from source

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
