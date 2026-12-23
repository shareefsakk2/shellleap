---
title: Transfer files with SFTP
description: Upload, download and edit files on a server in a two-pane SFTP tab. Drag and drop, replace prompts, edit in place, and how to move a whole folder.
sidebar:
  label: SFTP
---

An SFTP tab has two panes: your computer on the left and the server on the right. It uses the same saved host and login as the terminal, so there is nothing separate to set up.

Any of these opens one:

- the **SFTP** button on the host's card;
- **SFTP** next to a host in the new-session picker (<kbd>Ctrl+Shift+N</kbd>);
- **Open as SFTP** in the right-click menu of an open SSH tab;
- <kbd>Shift+Enter</kbd> on the host in the command palette, when SSH is your default. If SFTP is your default, <kbd>Enter</kbd> opens it.

<video controls muted loop playsinline preload="none" width="1400" height="1144" poster="/docs/media/shellleap-sftp-drag-upload-poster.webp" aria-label="Recording: in an SFTP tab for web-01, the pointer drags app-1.9.0.tar.gz from the local Downloads folder onto the server pane. The pane is outlined with the label Drop to upload to /srv/app, the transfer finishes, and the file appears in the server's folder."><source src="/docs/media/shellleap-sftp-drag-upload.mp4" type="video/mp4"></video>

## Browse

- Double-click a folder to open it. **Up one level** goes to the parent folder.
- Click the path at the top of a pane to type a path. Press <kbd>Enter</kbd> to go there, or <kbd>Esc</kbd> to go back.
- **Refresh** lists the folder again.
- <kbd>Ctrl+H</kbd> shows or hides hidden files (names that start with a dot). The default is in **Settings → SFTP → Show hidden files**.
- Click to select a file. <kbd>Ctrl</kbd>+click adds or removes files, and <kbd>Shift</kbd>+click selects a range.

The server pane opens in the host's **Default path** if it has one. The local pane opens in **Settings → SFTP → Local start folder**, or your home folder.

## Upload and download

Drag files from one pane to the other. The pane you drag onto is outlined and says where the files will go, for example "Drop to upload to /home/you/app". Dropping on the pane the files came from does nothing.

You can also right-click a file and choose **Upload** or **Download**. With several files selected, the item reads **Upload 3 files** or **Download 3 files**.

Only files can be transferred, not folders. See [Move a whole folder](#move-a-whole-folder).

Before an upload, ShellLeap checks the local files. If one looks like it holds secrets, such as a private key or an `.env` file, it asks **Upload files that may hold secrets?** first, with **Cancel upload** and **Upload anyway**. This check works with AI off.

If a file with the same name is already there, ShellLeap asks **Replace file?** with **Cancel**, **Skip** and **Replace**. When several files clash, turn on **Apply to all remaining** to answer once.

From version 1.2.7, the old file stays as it was until the new one is complete, so cancelling or losing the connection doesn't harm it. The new file gets the old one's permissions. If the old file changes during the transfer, ShellLeap leaves it alone and says so. In version 1.2.6 and earlier, the old file could be deleted or left incomplete, and uploaded and edited files got the permissions `666`, so other users of the server could read or change them.

:::caution[Files changed with version 1.2.6 or earlier]
Updating ShellLeap doesn't repair these files. Check private files, keys and `authorized_keys` that you uploaded or edited: right-click the file, choose **Permissions** and enter `600`, or run `chmod 600` on it. A server may refuse a key whose `authorized_keys` file other users can write to.
:::

### When ShellLeap asks before writing straight over a file

Sometimes the new file can't be put next to the old one first. ShellLeap then asks **Replace … without a safety copy?** Choose **Keep the old file**, or make a copy yourself before you choose **Replace it anyway**: if the transfer stops halfway, the old file is lost. ShellLeap asks when:

- you can't create files in that folder;
- the file belongs to another user or group, or a new file can't get the same permissions;
- the file has a second name (a hard link) or, for a download on Linux or macOS, the old file on your computer has an access list;
- the server can't rename files, as with some object storage, or doesn't show enough about the file, such as its type, size or permissions;
- the server refused to put the new file in the old one's place, as can happen with a file that is mounted by itself.

**Replace files in this folder until I disconnect** stops the question for that folder. If you keep the old file, the other files of the same transfer that need the question are kept too.

### Limits

- **Mounted files.** A single file that is mounted into a container, for example with `docker run -v /srv/app.conf:/etc/app.conf`, is a new file after you replace it on the server. The container keeps the old content until you restart it. Mount the folder instead. The first try to replace such a file can end with an error that leaves it unchanged; try again, and ShellLeap asks.
- **Room on the disk.** Until the new file is complete, both files are there, so the disk needs room for both. If there isn't enough, the old file stays.
- **Files that keep changing.** A file that changes during the transfer, such as a busy log, isn't replaced.
- **Links.** If you replace a link, ShellLeap replaces the file it points to, and the link stays. If that file is missing, nothing is transferred.
- **AI agents** can't answer the question above. Where you would be asked, their transfer is refused, and they are told why.
- **Access lists.** Access lists on the server (set with `setfacl`) are not kept, because SFTP doesn't show them. Users named in the list lose their access, and the file's group may get more than the list allowed. Check such a file with `getfacl` after you replace or edit it.

## Move a whole folder

If you drag only a folder, ShellLeap says "Folders can’t be transferred yet. Select files instead." If you drag files and folders together, it transfers the files and leaves the folders out. There is no sync between two folders and no scheduled transfer. Two ways around it:

- Select the files inside the folder instead. This works for one level at a time.
- Pack the folder into one file. Open an SSH tab on the same host (right-click the SFTP tab and choose **Open as SSH**) and run:

  ```bash
  tar -czf app.tar.gz -C /srv app
  ```

  Then download `app.tar.gz` in the SFTP tab. To go the other way, upload the archive and unpack it in the SSH tab with `tar -xzf app.tar.gz -C /srv`. That replaces files that are already there without asking.

## Transfers

Running and finished transfers are listed at the bottom of the tab, with their progress. Cancel one with its own button, or all with **Cancel all**.

## Edit a remote file

:::caution[Keep the tab connected until you have finished editing]
Saves you make after closing the tab, disconnecting or quitting are not uploaded. From version 1.2.7, ShellLeap names the files you opened with **Edit remote** and asks before it does one of these, if **Settings → Behavior → Confirm before closing** is on. If you save such a file after closing the tab or disconnecting, ShellLeap tells you once and shows where your copy is. After you quit, it can't tell you. Up to version 1.2.6, it says nothing.
:::

:::caution[Update before you use Edit remote in version 1.2.6 or earlier]
These faults could lose your work. They are fixed in version 1.2.7, but updating doesn't repair files that were already changed.

- **Two files with the same name could overwrite each other.** If you opened `config.php` from one folder and then `config.php` from another in the same SFTP tab, the second file's contents could replace the first file on the server, even if you saved nothing. If you did this, check the first file.
- **On Linux, your saves did not reach the server,** and ShellLeap didn't say so. If you relied on it, check those files on the server. Your changes may exist only in a copy under `/tmp` on your computer, which is usually cleared at a restart.
- **On every system, saves made after the connection dropped or after ShellLeap locked were not uploaded,** also without a word.

If your edits are only on your computer, save that copy in another folder first and [upload it](#upload-and-download). In those versions, opening the file with **Edit remote** again can replace your copy with the file from the server.
:::

Right-click a file on the server and choose **Edit remote**. ShellLeap downloads it and opens it in your computer's default app for that file type. While the tab is connected, it uploads the file each time you save. The status line then shows **Synced:** and the file name. During a new upload it can still show the save before.

If the connection is down when you save, ShellLeap says that the save was not uploaded. Reconnect, then save again.

Locking ShellLeap ends its connections. If you save while it is locked, or before the tab is connected again, ShellLeap tells you once it is unlocked, and uploads the file when that tab is connected again. A tab connects when you open it. Wait for **Synced:** before you close the tab or ShellLeap.

To go on after you disconnected or closed the tab, open the file with **Edit remote** again. If you had already saved something by then, save that copy in another folder first and [upload it](#upload-and-download): a new tab doesn't offer it.

From version 1.2.7, ShellLeap also asks you:

- **when you save, if the file was changed on the server after you opened it:** keep the server's file, or replace it with yours. This also covers a save from another tab. ShellLeap compares the contents of files up to 128 KB. For larger files it compares size and time, so it can miss someone else's change that keeps the size and comes within the same second;
- **when you open a file again, if your computer has edits of it that were not uploaded:** open your edited copy, or the server's file. The server's file replaces those edits. ShellLeap also asks after you restart it, if you open the file in the same tab. A restart of the computer can delete those edits.

From version 1.2.7, a save replaces the file on the server only when the whole new version has arrived, and so does **Apply and upload** after an AI edit. The [same exceptions and limits](#when-shellleap-asks-before-writing-straight-over-a-file) apply. If nobody answers the question within 2 minutes, the file on the server stays as it was: save again to be asked again.

Files that would run instead of opening in an editor, such as `.exe` or `.bat` on Windows, are refused. Download them and open them yourself if you trust them.

On the local side, **Open** opens the file with your computer's default app.

## Other file actions

Right-click a file for **Rename**, **Permissions** (octal, like `644`), **New folder**, **New file** and **Delete**. **New folder** and **New file** are also buttons at the top of each pane.

ShellLeap asks before deleting unless you turn off **Settings → SFTP → Confirm before deleting**.

## AI in SFTP

With [AI turned on](/docs/ai/turn-on-ai/), the server-side menu also has:

- **Explain this file**;
- **Edit with AI…**: describe the change, review the diff, then click **Apply and upload**;
- **Ask about this folder…**.

ShellLeap doesn't read files for AI when their names show they can hold secrets, such as keys and `.env` files. In other files, secrets it recognises are replaced with `[REDACTED]` before sending. A file that contains secrets can't be edited with AI, because the edit would write `[REDACTED]` over the real values.

## Next

- [SFTP through a jump host](/docs/guides/sftp-through-jump-host/)
- [Import your hosts from `~/.ssh/config`](/docs/connecting/import-ssh-config/)
