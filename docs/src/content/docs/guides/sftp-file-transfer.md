---
title: Transfer files with a two-pane SFTP browser
description: Upload, download and edit files on a server from a two-pane SFTP browser. Drag and drop, replace prompts, edit in place. Files only, not folders.
---

ShellLeap's SFTP tab has two panes: your computer on the left, the server on the right. You drag files from one to the other. This guide goes through the common jobs. For every menu item and setting, see the [SFTP reference](/docs/servers/sftp/).

SFTP runs over the same SSH login as the terminal. You use a saved host, so there is nothing separate to set up.

## Open the browser

Any of these opens an SFTP tab for a host:

- the **SFTP** button on the host's card;
- **Open SFTP browser** in the new-session picker (<kbd>Ctrl+Shift+N</kbd>);
- **Open as SFTP** in the right-click menu of an open SSH tab;
- <kbd>Shift+Enter</kbd> on the host in the command palette, when SSH is your default. If SFTP is your default, <kbd>Enter</kbd> opens it.

To land in the right folder, fill in the host's **Default path**. The server pane opens there. The local pane opens in your home folder unless you set **Settings → SFTP → Local start folder**.

## Upload files

1. Open the folder on the server where the files should go.
2. In the left pane, select the files. <kbd>Ctrl</kbd>+click adds or removes one, <kbd>Shift</kbd>+click selects a range.
3. Drag them onto the right pane. The pane is outlined and says where they will go, for example "Drop to upload to /srv/app".

You can also right-click and choose **Upload**. With several files selected it reads **Upload 3 files**.

Progress shows in the list at the bottom of the tab. **Cancel all** stops everything running.

### When a file is already there

ShellLeap asks **Replace file?** with **Cancel**, **Skip** and **Replace**. If several files clash, turn on **Apply to all remaining** and answer once.

**Replace** writes straight over the old file. If you cancel the transfer or the connection drops, you can lose the old file, so keep a copy of anything you need.

### Check the permissions afterwards

ShellLeap asks the server to set every file it uploads to `666`, so other accounts on the server may be able to read and change it. Right-click the uploaded file, choose **Permissions** and set the ones you want, such as `644`, or `600` for a private file.

### The secrets check

Before an upload, ShellLeap looks at the local files. If one looks like it holds secrets, such as a private key or an `.env` file, it asks **Upload files that may hold secrets?** with **Cancel upload** and **Upload anyway**. It is a prompt, not a block, and it works with AI off.

## Download files

Select files in the server pane and drag them to the left pane, or right-click and choose **Download**. Dropping files back on the pane they came from does nothing.

## Edit a file on the server

Right-click a file in the server pane and choose **Edit remote**. ShellLeap downloads it and opens it in your computer's default app for that file type. On Windows and macOS, each time you save, it uploads the file again, and the status line shows **Synced:** and the file name.

**On Linux, your changes are not uploaded, and ShellLeap doesn't tell you.** Download the file, edit it, then upload it instead.

Files that would run instead of opening in an editor, such as `.exe` or `.bat` on Windows, are refused.

## Rename, permissions, new folder, delete

Right-click a file for **Rename**, **Permissions** (octal, such as `644`), **New folder**, **New file** and **Delete**. **New folder** and **New file** are also buttons at the top of each pane. ShellLeap asks before it deletes, unless you turn off **Settings → SFTP → Confirm before deleting**.

<kbd>Ctrl+H</kbd> shows or hides hidden files. Click the path at the top of a pane to type a path, then <kbd>Enter</kbd>.

## What isn't supported: whole folders

**ShellLeap transfers files, not folders.** Drag a folder and it refuses with "This is a folder. Only files can be transferred." There is no recursive upload or download, and no folder sync.

Two ways around it:

- **Select the files inside the folder** instead of the folder itself. This works for one level at a time.
- **Pack the folder into one file, move that, and unpack it.** Open an SSH tab on the same host (right-click the SFTP tab and choose **Open as SSH**) and run:

  ```bash
  tar -czf app.tar.gz -C /srv app
  ```

  Then download `app.tar.gz` in the SFTP tab. To go the other way, upload the archive and unpack it in the SSH tab with `tar -xzf app.tar.gz -C /srv`. This is plain `tar`, nothing ShellLeap adds.

## Other limits

- There is no sync between two folders and no scheduled transfer.

## Next

- [A free SSH and SFTP client for Linux](/docs/guides/linux-ssh-client/)
- [Import your hosts from `~/.ssh/config`](/docs/connecting/import-ssh-config/)
- [SFTP reference](/docs/servers/sftp/)
