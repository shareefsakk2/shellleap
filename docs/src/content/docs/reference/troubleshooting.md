---
title: Troubleshooting and FAQ
description: What common connection, AI and agent errors mean and how to fix them, plus short answers to common questions.
---

## Connection errors

These are the messages ShellLeap shows when a connection fails.

| Message | What to do |
| --- | --- |
| `Connection refused: is SSH running on that port?` | Check the **Port** and that `sshd` is running on the server. |
| `Host not found: check the address` | The **Address** doesn't resolve. Check for typos, or use the IP address. |
| `Timed out: the host did not answer` | A firewall may drop the connection, or the host is down. You can raise **Settings → Connection → Connection timeout**. |
| `Host unreachable: check the network` | Your computer has no route to the host. Check your network or VPN. |
| `Authentication failed: check the username and login` | The username, password or key is wrong for this server. Check the host's **Username** and **Identity**. |
| `Wrong password, try again` | The password you typed was refused. |
| `The private key needs its passphrase (or the passphrase is wrong)` | Edit the identity in the Keychain and fill in **Passphrase**. |
| `Cannot read the private key: unsupported or damaged key` | Use an OpenSSH, PEM or PuTTY (`.ppk`) key. In version 1.2.6 and earlier, most PuTTY keys show this: update ShellLeap or [convert the key](/docs/connecting/keychain/#putty-keys). |
| `This PuTTY key is protected by a passphrase` | Edit the key in Keychain and enter its passphrase. |
| `The passphrase of this PuTTY key is wrong, or the key is damaged` | Enter the passphrase again in Keychain. If it is right, copy the `.ppk` file again from the original. |
| `This PuTTY key is damaged` or `incomplete` | Copy the whole `.ppk` file again from the original. |
| `This PuTTY key asks for too much memory or time to unlock` | Open the key in PuTTYgen and save it again with the default key file parameters. |
| `This type of PuTTY key is not supported` | Use an [Ed25519, RSA or ECDSA key](/docs/connecting/keychain/#putty-keys). |
| `Cannot read key file …: file not found` | The identity points to a key file that isn't there. Fix the path in the Keychain. |
| `No SSH agent found (SSH_AUTH_SOCK is not set)` | The identity uses **SSH agent**, but no agent is running for ShellLeap. Start one, or use a key instead. |
| `Connection closed during login` | The server closed the connection while logging in. Check the server's auth log. |
| `The server key for … has changed.` | See [The first connection](/docs/connecting/hosts-and-groups/#the-first-connection). |
| `Jump host …` | See [Jump hosts](/docs/connecting/jump-hosts/#when-it-fails). |

### The session keeps dropping

Set **Settings → Connection → Keep-alive interval** above 0 so idle connections are kept open, and turn on **Reconnect automatically**.

### A port forward doesn't work

See [Port forwarding](/docs/servers/port-forwarding/#status). The status bar shows which forwards failed and why.

## AI

### Ctrl+I goes to the shell instead of opening the AI bar

AI is off, or you chose **Don't show again** on the hint. Turn on **Use AI** in **Settings → AI and agents**.

### "AI tasks are off for …"

The server's AI task level is **Off**. Change it in **Settings → AI and agents → Privacy → AI tasks**. The message itself says "Settings → AI"; that is the **AI and agents** tab.

### AI won't send anything from a server

The host is production, or its **Send output and files to AI** setting is **Never** or **Only to a model on this computer**. See [Production servers](/docs/connecting/production-servers/).

### AI tasks don't work in a local tab on Windows

That is expected for now. On Windows, AI can't type into local terminals: PowerShell and cmd don't clear a half-typed line the way ShellLeap needs, so an approved command could run with other text. Use an SSH tab, or run the command yourself.

### My local model is refused

With **On this computer**, the **Server URL** must name a loopback address such as `http://127.0.0.1:11434`. Redirects are refused, and so is an address that is really one of ShellLeap's own port forwards.

## Agents

| Message the agent gets | Meaning |
| --- | --- |
| `ShellLeap is locked. Ask the person to unlock it.` | Unlock ShellLeap. |
| `Agent access is paused in ShellLeap (Stop all).` | Click **Resume** in **Settings → AI and agents**. |
| `This agent no longer has access to ShellLeap.` | The agent was revoked, or agents were turned off. Pair it again. |
| `The person using ShellLeap didn't allow this.` | You clicked **Deny**, or closed the window. |
| `… is set not to send data to cloud AI, so agents can't use it.` | See [Production servers](/docs/connecting/production-servers/). |

### The agent can't find a server

A server you haven't decided on is listed by name only, marked **not decided**. When the agent uses it, ShellLeap asks you. Production servers are never offered this way: set the level on the agent's card instead.

## FAQ

### Is ShellLeap free?

Yes. It is free and open source under the GNU General Public License v3.0 or later. You can use it for any purpose, including at work.

### Does ShellLeap need an account or the internet?

No. There is no account and no cloud sync. The only request ShellLeap makes on its own is the daily update check to GitHub, which you can turn off. On Linux and Windows, version 1.2.6 and earlier also download a spelling dictionary for your language from Google. Nothing you type is in that request, and version 1.2.7 no longer makes it. From version 1.2.6, the update check reads a small file from the latest release and GitHub counts how many times it is downloaded, so we see roughly how many copies are in use, but not who or where. Version 1.2.5 and earlier aren't counted this way. AI requests go only to the provider you set up. An agent you connect can pass what it reads to the company that runs its model.

### I forgot my master password

ShellLeap has no password reset, and the vault can't be opened without it. If you have a [backup](/docs/reference/settings/#backup) and remember its passphrase, you can import it into a new vault.

### How do I move ShellLeap to another computer?

Use **Settings → Backup → Export…** on the old computer and **Import…** on the new one. Turn on **Include passwords and keys** if you want them in the backup.

### Does it work on Intel Macs?

The Mac build is for Apple silicon only.

### Does it support Cmd shortcuts on macOS?

No. Shortcuts use <kbd>Ctrl</kbd> on every system. See [Keyboard shortcuts](/docs/reference/shortcuts/).

### Can I transfer whole folders over SFTP?

Not yet. Only files can be transferred. Select the files inside the folder.

### Where do I report a bug?

Open an [issue on GitHub](https://github.com/shareefsakk2/shellleap/issues). In the app, **Settings → About → Report a problem** opens a new issue.
