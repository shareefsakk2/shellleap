# ShellLeap 1.2.6

**If you use AI agents or AI tasks in ShellLeap, please update.** This release makes Read only access much stricter. It also fixes local terminals on Ubuntu 24.04, Debian 12 and Debian 13.

| System | Download |
| --- | --- |
| Windows (64-bit) | [ShellLeap-Setup-1.2.6.exe](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/ShellLeap-Setup-1.2.6.exe) |
| macOS (Apple silicon) | [ShellLeap-1.2.6-arm64.dmg](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/ShellLeap-1.2.6-arm64.dmg) |
| Debian, Ubuntu and relatives | [shell-leap_1.2.6_amd64.deb](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/shell-leap_1.2.6_amd64.deb) |
| Other Linux | [ShellLeap-1.2.6.AppImage](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.6/ShellLeap-1.2.6.AppImage) |

## Security

This affects versions 1.1.0 to 1.2.5. Agents and AI are off by default. If you never turned them on, you are not affected.

- **Read only was not strict enough.** In some cases, an agent or AI task set to Read only could change a file or run a command without asking you.
- **Some files that can hold secrets could be read.** Files such as `.env` files and private keys on a server could, in some cases, be returned to an agent or sent to your AI provider.
- **Lowering access did not stop work that had already started.** If you lowered an agent's level, marked a server as Production, or stopped it from sending data to AI, a change or command already under way there could carry on. Now ShellLeap stops what the new setting doesn't allow, for agents and AI tasks. Anything already done stays done. See the known limits below.

We found no way for these problems to expose your ShellLeap vault. ShellLeap connected agents only to servers you had given them access to, but a command run on a server can do whatever that login can, including reaching other machines.

We found this in our own review. We have no reports of it being used, but ShellLeap collects no usage data, so we can't be certain.

**What to do:** install 1.2.6. If an agent or AI task had access to a server with important secrets, look through the activity log in Settings → AI and agents. If you see something you don't expect, change those secrets.

### Known limits

We plan to work on these in 1.2.7. Most of them are in earlier versions too.

- **Read only is a safeguard, not a guarantee.** The new rules pass our own tests, but nobody outside the project has reviewed them yet. ShellLeap recognises secret files by their name and folder, so a copy under another name, or inside an archive, isn't recognised. A file can also be swapped at the moment it is read. Don't rely on Read only alone for a server that matters: give agents a separate login that can't read your secrets.
- **A command can keep running after you stop it.** Servers with OpenSSH older than 7.9, such as Ubuntu 18.04, ignore the request to end a command. ShellLeap tells you when the server didn't confirm that a command ended, so you can log in and check. A command typed in your own terminal tab, by an agent or an AI task, also keeps running there, and so can background programs that a command started.
- **If ShellLeap can't save the new setting,** for example because the disk is full, it uses the setting until you close the app, and tells you. Make the change again before you close it, or the old setting comes back.
- **On Windows, the connection between an agent and ShellLeap has one check fewer.** On Linux and macOS, ShellLeap checks that the connection is in a folder only your user can open. There is no such check on Windows yet. If other people use the same Windows PC, turn on agents only if you trust those accounts. This is about the computer ShellLeap runs on, not your servers.
- **The activity log can have gaps.** If ShellLeap can't write to the log, for example because the disk is full, the agent's action still goes ahead. Keep some disk space free if you rely on the log.

## Fixed

- **Local terminals open again on Ubuntu 24.04, Debian 12 and Debian 13.** The 1.2.5 Linux packages needed a newer system library (glibc 2.42) than those systems have, so a local tab said "Could not start shell". SSH and SFTP were not affected. The packages now run on glibc 2.35 or newer.

## Changed

### Read only now runs a much shorter list of commands

Agents set to Read only can still:

- List folders, read files, search for files by name, and read or follow logs.
- See system information, processes, the status of a service, and containers.
- Run these commands, one at a time, with common options:
  - Files: `ls`, `stat`, `du`, `df`, `find`, `cat`, `head`, `tail`, `wc`, `grep`
  - System: `free`, `uptime`, `uname`, `nproc`, `lscpu`, `lsblk`, `hostname`, `date`, `pwd`, `whoami`, `id`, `w`, `who`, `last`, `ps aux`, `ps -ef`
  - Network: `ss`, `netstat`, `ip addr`, `ip link`, `ip route`, `ip neigh`
  - Services and logs: `systemctl status` and a few other `systemctl` queries, `journalctl`, `dmesg`

[The full list](https://shellleap.com/docs/agents/access-levels/#what-read-only-can-run).

These no longer run at Read only:

| No longer runs | What to do |
| --- | --- |
| `docker ps` | The agent can list containers with its own tool. |
| `git`, `kubectl`, `nginx -t` and other `docker` commands | Set the server to **Ask before changes**. The agent can then ask, and you approve the command. |
| `sort`, `uniq`, and commands joined with pipes | The agent can run the first command and sort or count the result itself. |
| Wildcards such as `*.log`, and search patterns such as `error\|warn` | The agent can name the file, find it with its search tool, or search for one word at a time. |
| `zcat` and other ways to read compressed logs | Use **Ask before changes**, or `journalctl` where the service logs there. |
| `sudo`, variables and redirects | Use **Ask before changes**. |

### Other changes

- **AI tasks use the same command list, so they ask more often.** They can still join commands on it with pipes. `journalctl` and `systemctl` count only with `--no-pager`. At Ask before changes, a task asks you about anything else. At Read only, it stops instead.
- **On Windows servers, agents can no longer run read-only commands or follow a log.** The same goes for network devices and other servers whose shell ShellLeap doesn't recognise. Agents can still list, read and search files there, and at Ask before changes they can still ask you to run a command.
- **The update check reads a small file from the release.** GitHub counts how often that file is downloaded, which shows roughly how many copies are in use. The request carries no identifier and no version number. You can turn the automatic check off in Settings.

## Install

- **Windows:** run `ShellLeap-Setup-1.2.6.exe`. The installer isn't signed, so Windows may warn you. [What to click](https://shellleap.com/docs/getting-started/install/#first-launch-on-windows).
- **macOS:** open the `.dmg` and drag ShellLeap to Applications. The app isn't notarized by Apple, so macOS asks you to allow it the first time. [What to click](https://shellleap.com/docs/getting-started/install/#first-launch-on-a-mac).
- **Linux:** `sudo apt install ./shell-leap_1.2.6_amd64.deb`, or make the AppImage executable and run it.

Earlier versions: [CHANGELOG.md](https://github.com/shareefsakk2/shellleap/blob/master/CHANGELOG.md).
