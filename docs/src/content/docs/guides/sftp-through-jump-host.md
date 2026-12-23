---
title: SFTP through a jump host
description: Four ways to copy files to a server behind a bastion or jump host, from the command line, FileZilla, WinSCP, Cyberduck or ShellLeap, and which one to pick.
---

You can log in to the bastion. The server with your files sits behind it, and your SFTP program can't reach it directly. There's no need to copy files to the bastion first and then copy them again: SFTP can go through the bastion in one step.

The examples use a bastion at `bastion.example.com` (user `ana`) and a server at `10.0.0.5` (user `deploy`). Replace them with your own.

## Which way to pick

| You want | Use |
| --- | --- |
| One quick copy, a script, or a whole folder | [The `sftp` command](#from-the-command-line) |
| A Windows program that moves whole folders | [WinSCP](#winscp) |
| A Mac or Windows program that uses your existing SSH config | [Cyberduck](#cyberduck) |
| To keep using FileZilla, or another program that only takes a host and port | [An SSH tunnel](#filezilla-and-other-programs-use-a-tunnel) |
| A terminal and a file browser from one saved host, on Linux, Windows or a Mac with Apple silicon | [ShellLeap](#shellleap). It moves files, not whole folders |

## From the command line

OpenSSH's `sftp` has had a `-J` option since version 8.0 (April 2019):

```bash
sftp -J ana@bastion.example.com deploy@10.0.0.5
```

To avoid typing that each time, put both servers in `~/.ssh/config`:

```text
Host bastion
    HostName bastion.example.com
    User ana

Host files
    HostName 10.0.0.5
    User deploy
    ProxyJump bastion
```

Now `sftp files` works, and so do `ssh files` and `scp`. For a whole folder:

```bash
scp -r ./site files:/srv/app/
```

`scp` replaces files that are already there without asking.

If there are two bastions, list them in order with a comma: `ProxyJump first,second`.

Your private key stays on your computer. The bastion only passes the connection along, so you don't need to copy your key there or turn on agent forwarding.

## FileZilla and other programs: use a tunnel

FileZilla's issue tracker has had [a request for `ProxyCommand` support](https://trac.filezilla-project.org/ticket/7462), one way SSH does this, since 2011. It is still open. A tunnel works with FileZilla, or with any SFTP program that lets you set the host and port.

1. In a terminal, open the tunnel and leave it running. Once you are logged in, it prints nothing.

   ```bash
   ssh -N -L 2222:10.0.0.5:22 ana@bastion.example.com
   ```

2. In your SFTP program, connect to host `localhost`, port `2222`, with the username and login for the **server**, not the bastion.
3. When you're done, press <kbd>Ctrl+C</kbd> in the terminal.

Use a different local port for each server. If you point port 2222 at another server later, your program will warn that the host key has changed, because it remembers the key for `localhost:2222`.

## WinSCP

WinSCP (free, Windows only) can open the tunnel itself:

1. In the Login dialog, choose SFTP and fill in the **server's** details.
2. Click **Advanced**, then open **Connection → Tunnel**.
3. Tick **Connect through SSH tunnel** and fill in the **bastion's** host name, username and login.

It can also import hosts from an OpenSSH config file, including a single `ProxyJump`. For more than one hop, [its documentation](https://winscp.net/eng/docs/ui_login_tunnel) says to set up the tunnel with another tool, such as PuTTY.

## Cyberduck

Cyberduck (free, Mac and Windows) [reads `ProxyJump` from `~/.ssh/config`](https://docs.cyberduck.io/protocols/sftp/), from version 7.7. Set up the config file as above, then make a bookmark for the server. The host name in the bookmark must match the one in the config file.

## ShellLeap

[ShellLeap](https://shellleap.com/) is our own free, open-source SSH and SFTP client. A jump host is a setting on the saved host, and it applies to the terminal and the file browser alike.

**If the servers are already in your SSH config:** on the **Hosts** page, click **Import**, tick the server and import it. Its `ProxyJump` becomes the jump host, and the bastion is added too if you don't have it yet.

**To set it up by hand:**

1. Save the bastion as a host, with its own login.
2. Add the server as a host with the address the bastion uses for it, such as `10.0.0.5`.
3. Under **Network and tunneling**, choose the bastion in **Jump host**, then click **Add host**.

Click **SFTP** on the server's card. The first time, ShellLeap asks whether you trust each server's key, the bastion first. Then your files are on the left and the server's are on the right, and you [drag files across](/docs/servers/sftp/). Before you replace an important file, [keep a copy](/docs/servers/sftp/#upload-and-download): cancelling can delete the original, and a dropped upload can leave it incomplete. An upload or edit also [resets the file's permissions](/docs/servers/sftp/#upload-and-download), so other users of the server may be able to read and change it: set them again afterwards, for example with `chmod 600`.

A jump host can have its own jump host, for networks with more than one hop. Set it on the saved bastion: the import keeps only the first entry of a comma-separated `ProxyJump` list.

**When another tool is the better choice:** ShellLeap can't move a whole folder or keep two folders in sync, and it speaks only SFTP, not FTP or S3. For folders, use `scp -r`, WinSCP or Cyberduck. For scheduled or scripted transfers, use the command line or WinSCP. The Windows installer is unsigned and the Mac build isn't notarized by Apple, so both [show a warning](/docs/getting-started/install/) the first time.

## When it doesn't work

Test the two steps separately. First log in to the bastion on its own. Then, from the bastion, check that it can reach the server's SSH port:

```bash
nc -vz 10.0.0.5 22
```

- **The bastion login fails.** Fix that first. ShellLeap names the step that failed, for example `Jump host bastion.example.com: Authentication failed: check the username and login`.
- **The bastion can't reach the server.** Check the address. It must be the one that works from the bastion, not from your computer. ShellLeap says `Jump host bastion.example.com could not reach 10.0.0.5:22`.
- **`stdio forwarding failed` from `sftp` or `ssh`.** The bastion couldn't open the connection. If the address is right, the bastion may not allow forwarding: ask its administrator about `AllowTcpForwarding`. The tunnel needs it too, and so does ShellLeap.
- **The server refuses your login.** The server needs its own username and key. Being let in to the bastion doesn't log you in to the server.

Some companies use a bastion product with its own login steps instead of a plain SSH server. These methods may not work there, so follow that product's guide.

## How this was checked

On 22 December 2026 we ran the `sftp -J`, `ProxyJump`, `scp -r` and tunnel steps with OpenSSH 9.2 against a test server that could only be reached through a bastion, and ran ShellLeap's own SFTP code through the same kind of bastion. We didn't install FileZilla, WinSCP or Cyberduck: those sections come from their own pages, read the same day. If something is wrong, please [open an issue](https://github.com/shareefsakk2/shellleap/issues).

## Next

- [Jump hosts in ShellLeap](/docs/connecting/jump-hosts/)
- [Transfer files with SFTP](/docs/servers/sftp/)
- [Import your hosts from `~/.ssh/config`](/docs/connecting/import-ssh-config/)
