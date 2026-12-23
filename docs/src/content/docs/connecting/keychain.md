---
title: Keychain
description: Save passwords and SSH keys once, use them on many hosts, and see how they are stored.
---

The **Keychain** page holds identities: a password or key that you save once and use on as many hosts as you like. Change it in one place, and every host that uses it gets the change.

## Add an identity

1. Open **Keychain** in the sidebar and click **New identity**.
2. Give it a **Name**, such as "My AWS key".
3. Choose a **Type**: **Password**, **Private key** or **SSH agent**.
4. Click **Add identity**.

Then choose the identity in a host's **Identity** field.

### Password

Type the password. It is stored in the encrypted vault.

### Private key

Choose how to give the key:

- **Paste key**: paste the key text, starting with `-----BEGIN OPENSSH PRIVATE KEY-----` or similar. It is stored in the encrypted vault.
- **Key file**: give a path such as `~/.ssh/id_ed25519`. The file is read each time you connect, so it stays on disk and out of the app.

OpenSSH and PEM keys are supported. Fill in **Passphrase** only if the key is encrypted.

#### PuTTY keys

From version 1.2.7, ShellLeap reads PuTTY (`.ppk`) keys as they are, with or without a passphrase:

| Key type | Version 3 files (PuTTY 0.75 and later) | Version 2 files |
| --- | --- | --- |
| Ed25519 | Yes | Yes |
| RSA | Yes | Yes |
| ECDSA (nistp256, nistp384, nistp521) | Yes | Yes |
| DSA, Ed448 | No | No |

Paste the key or choose the file. If it has a passphrase, enter it under **Passphrase**. ShellLeap unlocks the key in memory when you connect and doesn't write the unlocked key anywhere.

DSA and Ed448 keys don't work after converting either. Make a new Ed25519 key for those servers.

ShellLeap refuses a key that asks for more than 256 MB of memory or a very long time to unlock. PuTTYgen's default settings are far below that. If you raised them, open the key in PuTTYgen and save it again with the default key file parameters.

Version 1.2.6 and earlier read only RSA keys in version 2 files. There, update ShellLeap, or convert the key: in PuTTYgen, load the `.ppk` file and choose **Conversions → Export OpenSSH key**. On Linux or macOS, with PuTTY's command-line tools:

```bash
puttygen mykey.ppk -O private-openssh -o mykey
```

### SSH agent

Uses the keys loaded in your running SSH agent. ShellLeap never sees the keys.

On Windows, this means Windows' own OpenSSH agent. ShellLeap doesn't look for Pageant, so keys loaded only in Pageant don't work. Add the key to the Windows agent with `ssh-add`, or use a **Private key** identity. `ssh-add` needs the key in OpenSSH format, so [convert a `.ppk` file](#putty-keys) first.

## The list

Each identity shows its type, such as **OpenSSH private key**, **PuTTY private key** or **Password**, and which hosts use it. **Not used by any host** doesn't count hosts that use the identity only as their [Agent login](/docs/connecting/production-servers/#agent-login). Check that before you delete it: without it, agents can connect with your own login. Use **Search identities** to find one.

## How they are stored

- Hosts, passwords, pasted keys and passphrases are stored in one vault on your computer, encrypted with AES-256-GCM. The key comes from your master password (PBKDF2-SHA256).
- Key files you point to are not copied. Only their path is stored.
- The master password itself can be remembered in your system keychain. See [First start](/docs/getting-started/first-start/#the-system-keychain).
- Nothing is synced anywhere. There is no account.
- ShellLeap doesn't give saved passwords or keys to AI or agents, and it removes the ones it recognises from what they get back. See [How ShellLeap keeps keys from agents](/docs/agents/keys/).

## Trusted hosts

The Keychain page also lists **Trusted hosts**: the server keys you accepted. A server whose key changes is blocked until you remove its old key here.

## Backup

To move your hosts and Keychain to another computer, use **Settings → Backup**. See [Settings](/docs/reference/settings/#backup).
