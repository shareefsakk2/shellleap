# ShellLeap 1.2.7

**Please update, and then check private files that you uploaded or edited over SFTP.** Versions up to 1.2.6 could lose a file you were replacing, and could open files on a server to its other users. **Edit remote** could overwrite one file with another of the same name, and on Linux its saves never reached the server. This release fixes all of these, but it can't repair files that were already changed. It also stops a lock from leaving snippets unencrypted on your disk: **if you keep passwords in snippets and used the lock, please read that section.** Agent and AI settings are protected better, and PuTTY keys now work without converting them.

| System | Download |
| --- | --- |
| Windows (64-bit) | [ShellLeap-Setup-1.2.7.exe](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.7/ShellLeap-Setup-1.2.7.exe) |
| macOS (Apple silicon) | [ShellLeap-1.2.7-arm64.dmg](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.7/ShellLeap-1.2.7-arm64.dmg) |
| Debian, Ubuntu and relatives | [shell-leap_1.2.7_amd64.deb](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.7/shell-leap_1.2.7_amd64.deb) |
| Other Linux | [ShellLeap-1.2.7.AppImage](https://github.com/shareefsakk2/shellleap/releases/download/v1.2.7/ShellLeap-1.2.7.AppImage) |

## Files changed over SFTP: please check

This affects all versions up to 1.2.6, with or without AI.

- **Other users of a server could read or change your files.** Files you uploaded, saved with **Edit remote** or changed with an AI edit got the permissions `666`, even if they were private before. Files now keep their permissions when you replace them.
- **The old file could be lost.** Cancelling a transfer that replaced a file could delete the original, and a dropped connection could leave a cut-off file. ShellLeap now puts the new file in place only once all of it has arrived. Where a server, folder or file doesn't allow that, it asks before it writes straight over the old file. If you say yes and that transfer stops halfway, the old file is lost.
- **Edit remote could overwrite one file with another of the same name.** If you opened `config.php` from one folder and then `config.php` from another in the same SFTP tab, the second file could replace the first one on the server, even if you saved nothing. If you did this, check the first file. Now each file has its own copy on your computer.
- **On Linux, saves from Edit remote did not reach the server.** The editor opened, but saving the file did not send it back, and ShellLeap didn't say so. If you relied on it, check those files on the server. Your edits may exist only on your computer, in a folder under `/tmp` whose name starts with `shellleap_sync_`. That folder is usually cleared at a restart, so look before you restart. Now ShellLeap uploads your saves while the tab is connected. We tested this on Ubuntu 24.04 with the Xfce desktop.

**1.2.7 does not repair files that earlier versions changed.** Check private files, keys and `authorized_keys` on your servers. To close a file again, run for example `chmod 600 ~/.ssh/authorized_keys`, or right-click it in the SFTP tab, choose **Permissions** and enter `600`. Scripts may need their execute permission back, for example with `chmod 755`.

## Snippets and names of servers and tabs

- **Locking no longer leaves snippets or the names of servers and tabs unencrypted.** This can happen in versions up to 1.2.6: if you save a snippet or change tabs in the moment ShellLeap locks, all your snippets, or the names of your servers and tabs, can be left unencrypted on your disk, and they can stay readable after the next unlock. Only your own user account on that computer can read these files. Your login passwords, keys and AI keys were not affected. 1.2.7 stops this, and encrypts such files when you first unlock it. **If you keep passwords in snippets and used the lock, consider changing them:** a backup of your computer can still hold a readable copy.

We found this in our own review. We have no reports of anyone reading such files, but ShellLeap collects no usage data, so we can't be certain.

## Security of agents and AI

This affects versions 1.1.0 to 1.2.6. Agents and AI are off by default.

- **Agent and AI settings must be encrypted.** In earlier versions, another program running under your account on your computer could change what agents and AI tasks were allowed to do, without your master password. ShellLeap now refuses agent and AI settings that aren't encrypted. Agents and AI are then off, ShellLeap tells you, and it keeps the file for you to look at. Your servers, terminals and files work as before.
- **Stricter check of encrypted settings.** ShellLeap refuses a settings file whose check value was shortened.

We found this in our own review. We have no reports of it being used, but ShellLeap collects no usage data, so we can't be certain.

## After you update

- **Unlock ShellLeap once.** That encrypts snippets and tabs that an earlier version left unencrypted.
- **If you keep passwords in snippets and used the lock,** consider changing them, as described above.
- **If you uploaded or edited files over SFTP,** check the permissions of private ones, as described above.
- **If you used Edit remote on two files with the same name,** check the one you opened first, as described above.
- **If you used Edit remote on Linux,** check that your changes are on the server, as described above.
- **If you use agents or AI tasks,** open Settings → AI and agents once and check that each access level is the one you chose. Earlier versions could not tell you if something else had changed it.
- **If you started with ShellLeap 0.1,** your saved servers and logins may still have been unencrypted. ShellLeap encrypts them when you unlock. If you had set up agents or AI, they are then turned off once, and you choose their access again. Your servers and logins stay.
- **If you added the AppImage to your menu** with a tool for that, add the new one again. The old entry may start ShellLeap without its sandbox.
- **Otherwise** there is nothing to do.

## Changed

- **No more red lines under misspelled words on Linux and Windows.** ShellLeap used to download a spelling dictionary from Google when it first started. It no longer does, so it can't mark misspelled words there, for example in the AI boxes. A dictionary that was already downloaded stays, unused.
- **More careful texts about AI and agents.** Settings, sign-in windows and the tool descriptions that agents read promised too much in places. They now say that ShellLeap can miss a secret, that a command an agent runs can print one, that the activity log can have gaps, and that changes run without asking at Full control. What AI and agents may do has not changed through this.

## Fixed

- **Edit remote no longer deletes edits that were not uploaded without asking.** In versions up to 1.2.6, opening the file again replaced them with the server's file, without a word. Now ShellLeap asks first, also after you restarted it, if you open the file in the same tab. A restart of the computer can still delete such edits.
- **Edit remote asks before it replaces someone else's change, or yours from another tab.** In versions up to 1.2.6, if a file was changed on the server after you opened it, or was open in two tabs, the later save replaced the earlier one without a word. Now ShellLeap compares the contents of files up to 128 KB, and keeps track of saves from its own tabs with the same server address and login for files of any size. **For files above 128 KB,** a change by someone else that keeps the size and comes within the same second can still go unnoticed.
- **Edit remote warns you before later saves stop reaching the server.** In versions up to 1.2.6, if you closed the tab, disconnected or quit while a file was still open in your editor, later saves stayed on your computer, and ShellLeap didn't say so. Now it names the files and asks first, if **Confirm before closing** is on. If you save after closing the tab or disconnecting, it tells you once and shows where your copy is. After you quit, it can't tell you.
- **Edit remote no longer sends mixed or cut-off files** when you save again during an upload, or open the same file twice.
- **Edit remote also notices saves that macOS doesn't report.** In versions up to 1.2.6, ShellLeap relied on the system to report each save. On a Mac, a save made just as this or another file was opened or closed with **Edit remote** could go unnoticed. It was then not uploaded, and ShellLeap didn't say so. Now ShellLeap also looks at the open files itself, twice a second. An automated test on a Mac led us to this; we haven't tried it in the running app on a Mac.
- **Locking also ends SFTP connections that are still being made.** Before, such a connection could finish and stay open while ShellLeap was locked.
- **Stopping a command works on older servers.** Servers with OpenSSH older than 7.9, such as Ubuntu 18.04, ignore the request to end a command, so it ran on. ShellLeap now ends it itself. If it can't confirm that, it still tells you.
- **No agent changes without a record.** If the activity log can't be written, for example because the disk is full, agents and AI tasks can't change anything until it can. They can still read.
- **Lowered access isn't lost.** If a lower access level can't be saved, ShellLeap tries again every minute and when it closes. If ShellLeap is ended by force or the power fails before that, the next start uses the lower level where ShellLeap could keep a note of it, and names the agent and server.
- **PuTTY keys work as they are.** Ed25519, RSA and ECDSA keys in `.ppk` files, including the version 3 files that PuTTYgen saves by default, work with or without a passphrase. Before, only RSA keys in version 2 files did. If a key can't be used, ShellLeap says why. DSA and Ed448 keys are not supported.
- **Saved servers and keys are safer if the power fails.** ShellLeap replaced the old file with the new one without waiting until the new one was really on the disk. On some systems, a power failure or crash right after a save could leave an empty file. Now ShellLeap waits, and keeps the old file if the new one can't be written. We tested this with a simulated power failure.
- **AI keys and agent settings are kept when their file can't be read.** Before, ShellLeap could replace them with empty settings. Now it leaves the file alone and tells you. It also tells you when your saved servers, keys, snippets or tabs can't be read, instead of only showing an empty list.
- **Your master password opens the vault in two cases where it didn't.** It now works also when ShellLeap can't save it in the system keychain, and a first setup that was interrupted can be done again. Before, both could keep you out, although your saved servers were still there.
- **The AppImage tells you when Linux blocks its sandbox.** On Ubuntu 24.04 and later it used to end without a word. Now it says so and points to the .deb, which works there.
- **The AppImage's menu entry no longer turns the sandbox off.** Tools that add an AppImage to your menu could use that entry and start ShellLeap without this protection. If you added an earlier AppImage to your menu with such a tool, add the new one again.
- **The .deb asks for three libraries it needs,** libgbm1, libasound2 and libx11-xcb1, so it also starts on very small systems.
- **A clearer text when you set your master password.** It says that saved hosts, passwords and pasted keys are encrypted, and that ShellLeap asks for the password again after it locks.

## Known limits

- **Edit remote can only upload while the SFTP tab is connected.** If the connection is down when you save, ShellLeap tells you. Reconnect, then save again. If you save while ShellLeap is locked, it tells you after you unlock it, and uploads the file when the tab is connected again. **Keep the tab connected until you have finished editing.** After you quit, ShellLeap can't tell you about later saves. To go on, open the file with **Edit remote** again.
- **Edit remote can't promise that every save arrives.** The status line shows **Synced:** and the file name when one has. If the server stops answering during a save and you disconnect, ShellLeap gives that save up after three minutes without progress; a later save of the file waits until then.
- **For files above 128 KB, Edit remote can miss a change made on the server** if it keeps the file's size and comes within the same second. Your save then replaces it without a question.
- **Edit remote and the lock were tried in the running app on Linux only.**
- **Settings such as the theme and the font are not encrypted.** Neither is the list of known servers. Saved servers, passwords, pasted keys, snippets, tabs, and AI and agent settings are. A key file you point to stays as it is.
- **Replacing a file over SFTP doesn't keep access lists** set with `setfacl`, and a file that is mounted by itself into a container shows its old content there until the container restarts. Replacing needs room on the disk for both the old and the new file, and a file that keeps changing during the transfer, such as a busy log, isn't replaced. [More about replacing files](https://shellleap.com/docs/servers/sftp/#limits).
- **Encrypted settings can't stop every program on your computer.** A program that already runs under your account can still do harm, for example by changing ShellLeap itself or by putting back an older copy of your encrypted settings. Run only programs you trust.
- **Read only is a safeguard, not a guarantee.** ShellLeap recognises secret files by their name and folder, so a copy under another name, or inside an archive, isn't recognised. For a server that matters, give agents a separate login that can't read your secrets.
- **If the saved Agent login of a server was deleted from the Keychain, an agent can connect with your own login,** so check that it still exists.
- **Some commands can keep running after you stop them,** for example one that runs as another user through `sudo`, a program that a command started in the background, or a command typed in your own terminal tab.
- **On a disk that can only be read, a lowered access level can still be lost** if ShellLeap is ended by force. ShellLeap tells you when it can't save the level.
- **An AI edit that you approve yourself in the editor** is still saved when the activity log can't be written.
- **On Windows, the connection between an agent and ShellLeap has one check fewer** than on Linux and macOS. If other people use the same Windows PC, turn on agents only if you trust those accounts.
- **The AppImage still can't start on Ubuntu 24.04 and later,** because Ubuntu blocks the sandbox it needs. It now shows a message. Use the .deb there.
- **If you go back to 1.2.6,** it doesn't know about a lowered level that wasn't saved yet, PuTTY keys that need 1.2.7 stop working there, and the faults above are back, including Edit remote on Linux and the one with the lock.

## Install

- **Windows:** run `ShellLeap-Setup-1.2.7.exe`. The installer isn't signed, so Windows may warn you. [What to click](https://shellleap.com/docs/getting-started/install/#first-launch-on-windows).
- **macOS:** open the `.dmg` and drag ShellLeap to Applications. The app isn't notarized by Apple, so macOS asks you to allow it the first time. [What to click](https://shellleap.com/docs/getting-started/install/#first-launch-on-a-mac).
- **Linux:** on Debian, Ubuntu and their relatives, run `sudo apt install ./shell-leap_1.2.7_amd64.deb`. On other distributions, make the AppImage executable and run it; it needs FUSE 2.

Earlier versions: [CHANGELOG.md](https://github.com/shareefsakk2/shellleap/blob/master/CHANGELOG.md).
