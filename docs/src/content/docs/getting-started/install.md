---
title: Install
description: Download ShellLeap for Linux, Windows or macOS, and keep it up to date.
---

Download ShellLeap from [shellleap.com](https://shellleap.com/#download) or from the [releases page on GitHub](https://github.com/shareefsakk2/shellleap/releases/latest). Every release has these files:

| System | File | Notes |
| --- | --- | --- |
| Linux | `.deb` package | Debian, Ubuntu and their relatives |
| Linux | AppImage | Any other distribution |
| Windows | Installer (`.exe`) | 64-bit Windows |
| macOS | Disk image (`.dmg`) | Apple silicon Macs only |

## Linux

**.deb package.** Install it with apt, which also pulls in what it needs:

```bash
sudo apt install ./shell-leap_1.2.5_amd64.deb
```

Use the file name of the version you downloaded.

**AppImage.** Make the file executable and run it:

```bash
chmod +x ShellLeap-*.AppImage
./ShellLeap-*.AppImage
```

## Windows

Run `ShellLeap-Setup-<version>.exe`, for example `ShellLeap-Setup-1.2.5.exe`.

### First launch on Windows

The installer isn't signed with a publisher certificate, so Windows may warn you before it runs.

<!-- UNVERIFIED (owner to check on a Windows PC before publishing): that SmartScreen shows its warning for this file, the exact wording and button names below, and the closing sentence. Delete this comment once tested. What is verified: the v1.2.5 installer has no Authenticode signature. -->

1. Run the installer. If a blue **Windows protected your PC** window appears, click **More info**, then **Run anyway**.
2. Follow the installer's steps.

You only need to do this when you install. ShellLeap starts normally afterwards.

## macOS

Open the `.dmg` and drag ShellLeap to Applications. The Mac build is for Apple silicon only.

### First launch on a Mac

The Mac build isn't notarized by Apple, so macOS asks you to allow it the first time you open it.

<!-- UNVERIFIED (owner to check on an Apple silicon Mac before publishing): the whole sequence below, and the closing sentence. Delete this comment once tested. It is the usual macOS way to allow an app that isn't notarized; the menu names differ between macOS versions. Nothing in the README or the release files describes these steps. -->

1. Open ShellLeap from Applications. macOS says it can't check the app for malware, or that it can't be opened. Close that message.
2. Open **System Settings → Privacy & Security** and scroll down to **Security**.
3. Click **Open Anyway** next to the message about ShellLeap, then confirm with your password or Touch ID. macOS asks once more: click **Open**.

On older versions of macOS, you can instead Control-click (or right-click) ShellLeap in Applications, choose **Open**, then click **Open** again.

You only need to do this once. ShellLeap starts normally afterwards.

## Only one copy runs

ShellLeap runs as a single copy. Opening it again brings the open window to the front instead of starting a second one.

## Updates

ShellLeap never updates itself. It tells you when a new version is out, and you download and install it yourself.

- Once a day, ShellLeap asks GitHub for the latest release. The request carries no identifier and no version number.
- From the next release after 1.2.5, it does this by downloading a small file, `latest.json`, from the latest release. GitHub counts how many times that file is downloaded, which is how we will see roughly how many copies of ShellLeap are in use. Nothing in it tells us who you are or which computer asked. Version 1.2.5 and earlier read GitHub's information about the latest release instead, and aren't counted this way.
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
