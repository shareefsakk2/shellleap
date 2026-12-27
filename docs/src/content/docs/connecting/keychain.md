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

OpenSSH and PEM keys are supported. Of PuTTY (`.ppk`) files, only RSA keys in the older version 2 format work. Convert any other in PuTTYgen with **Conversions → Export OpenSSH key**, and use the exported file. Fill in **Passphrase** only if the key is encrypted.

### SSH agent

Uses the keys loaded in your running SSH agent. ShellLeap never sees the keys.

## The list

Each identity shows its type, such as **OpenSSH private key** or **Password**, and which hosts use it as their **Identity**. Hosts that use it only as their **Agent login** aren't counted, even when it says **Not used by any host**. Check your hosts' [Agent login](/docs/connecting/production-servers/#agent-login) before you delete one. Use **Search identities** to find one.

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
