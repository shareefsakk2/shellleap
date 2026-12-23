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

:::caution[Before you replace an important file, keep a copy]
ShellLeap writes the new file straight over the old one. If you cancel partway, the old file is lost: on the server for an upload, on your computer for a download. If the connection drops, an upload leaves an incomplete file on the server, and a download loses the old file on your computer.

An upload, **Edit remote** or an AI edit also sets the file's permissions on the server to `666`, even if it was private, so other users of that server may be able to read and change it. Set them again afterwards: right-click the file, choose **Permissions** and enter `600` for a private file, or run `chmod 600` on it.
:::

## Move a whole folder

If you drag only a folder, ShellLeap says "Folders can’t be transferred yet. Select files instead." If you drag files and folders together, it transfers the files and leaves the folders out. There is no sync between two folders and no scheduled transfer. Two ways around it:

- Select the files inside the folder instead. This works for one level at a time.
- Pack the folder into one file. Open an SSH tab on the same host (right-click the SFTP tab and choose **Open as SSH**) and run:

  ```bash
  tar -czf app.tar.gz -C /srv app
  ```

  Then download `app.tar.gz` in the SFTP tab. To go the other way, upload the archive and unpack it in the SSH tab with `tar -xzf app.tar.gz -C /srv`. That replaces files that are already there without asking.

## Transfers

Running and finished transfers are listed at the bottom of the tab, with their progress. Cancel one with its own button, or all with **Cancel all**. Cancelling a transfer that is replacing a file [loses the old file](#upload-and-download).

## Edit a remote file

:::caution[Keep the tab connected and ShellLeap unlocked until you have finished editing]
Saves you make after closing the tab, after the connection ends or after ShellLeap locks are not uploaded, even if you connect again. ShellLeap doesn't tell you. If that happened, save your edited file in another folder and [upload it](#upload-and-download). Don't open it with **Edit remote** again first: that can replace your edited copy with the file from the server.
:::

:::caution[Don't open two files with the same name in one SFTP tab]
In version 1.2.6 and earlier, **Edit remote** keeps one copy per file name for each tab. If you open `config.php` from one folder and then `config.php` from another, the second file's contents can replace the first file on the server, even if you save nothing. Open the second file in a separate SFTP tab. If you have already done this, check the first file.
:::

Right-click a file on the server and choose **Edit remote**. ShellLeap downloads it and opens it in your computer's default app for that file type. On Windows and macOS, each time you save, it uploads the file again. The status line shows **Synced:** and the file name.

:::caution[On Linux, don't use Edit remote in version 1.2.6 or earlier]
The file opens, but your saves may never reach the server, and ShellLeap doesn't tell you. Download the file, edit it on your computer and [upload it again](#upload-and-download) instead.

If you have already used **Edit remote** on Linux, check the file on the server. Your changes may exist only in a copy under `/tmp` on your computer, which is usually cleared at a restart. Save that copy in another folder first: opening the file with **Edit remote** again can replace it.
:::

Each save writes straight over the file on the server, and so does **Apply and upload** after an AI edit. If the connection drops partway, the file can be left incomplete, so keep a copy of an important file first. Each save also [resets the file's permissions](#upload-and-download), so set them again when you have finished.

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
