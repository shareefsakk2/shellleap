---
title: SFTP
description: Browse files on a server, drag files to upload or download them, follow transfers, and edit remote files.
---

An SFTP tab has two panes: your computer on the left and the server on the right. Open one with the **SFTP** button on a host card, **Open SFTP browser**, or <kbd>Shift+Enter</kbd> on a host in the command palette (when SSH is your default).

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

Only files can be transferred, not folders. Select the files inside a folder instead.

Before an upload, ShellLeap checks the local files. If one looks like it holds secrets, such as a private key or an `.env` file, it asks **Upload files that may hold secrets?** first, with **Cancel upload** and **Upload anyway**. This check works with AI off.

If a file with the same name is already there, ShellLeap asks **Replace file?** with **Cancel**, **Skip** and **Replace**. When several files clash, turn on **Apply to all remaining** to answer once.

:::caution
**Replace** writes straight over the old file. If you cancel the transfer or the connection drops, you can lose the old file, so keep a copy of anything you need.

ShellLeap also asks the server to set every file it uploads to `666`, so other accounts on the server may be able to read and change it. This includes files saved from **Edit remote** and **Edit with AI…**. Afterwards, right-click the file, choose **Permissions** and set them again.
:::

## Transfers

Running and finished transfers are listed at the bottom of the tab, with their progress. Cancel one with its own button, or all with **Cancel all**.

## Edit a remote file

Right-click a file on the server and choose **Edit remote**. ShellLeap downloads it and opens it in your computer's default app for that file type. On Windows and macOS, each time you save, it uploads the file again. The status line shows **Synced:** and the file name.

**On Linux, your changes are not uploaded, and ShellLeap doesn't tell you.** Download the file, edit it, then upload it instead.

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
