# ShellLeap 1.2.6

| System | Download |
| --- | --- |
| Windows (64-bit) | [ShellLeap-Setup-1.2.6.exe](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/ShellLeap-Setup-1.2.6.exe) |
| macOS (Apple silicon) | [ShellLeap-1.2.6-arm64.dmg](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/ShellLeap-1.2.6-arm64.dmg) |
| Debian, Ubuntu and relatives | [shell-leap_1.2.6_amd64.deb](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/shell-leap_1.2.6_amd64.deb) |
| Other Linux | [ShellLeap-1.2.6.AppImage](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/ShellLeap-1.2.6.AppImage) |

## Fixed

- **Local terminals open again on Ubuntu 24.04, Debian 12 and Debian 13.** The 1.2.5 Linux packages needed a newer system library (glibc 2.42) than those systems have, so a local tab said "Could not start shell". SSH and SFTP were not affected. The packages now run on glibc 2.35 or newer.

## Changed

- **The update check reads a small file from the release.** GitHub counts how often that file is downloaded, which shows roughly how many copies are in use. The request carries no identifier and no version number. You can turn the automatic check off in Settings.

## Install

- **Windows:** run `ShellLeap-Setup-1.2.6.exe`. The installer isn't signed, so Windows may warn you. [What to click](https://shellleap.com/docs/getting-started/install/#first-launch-on-windows).
- **macOS:** open the `.dmg` and drag ShellLeap to Applications. The app isn't notarized by Apple, so macOS asks you to allow it the first time. [What to click](https://shellleap.com/docs/getting-started/install/#first-launch-on-a-mac).
- **Linux:** `sudo apt install ./shell-leap_1.2.6_amd64.deb`, or make the AppImage executable and run it.

Earlier versions: [CHANGELOG.md](https://github.com/shareefsakk2/shellleap/blob/master/CHANGELOG.md).
