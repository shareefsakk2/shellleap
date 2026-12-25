---
title: First start
description: Create your master password, unlock ShellLeap, and lock it when you step away.
---

## Create a master password

The first time you start ShellLeap, it asks you to **Create a master password**. Type it twice and click **Create vault**. It must be at least 8 characters.

The password encrypts your saved hosts, passwords and pasted keys on your computer, with AES-256-GCM and a key derived from the password (PBKDF2-SHA256). If you choose a key file, it stays where it is and only its path is saved. Your settings and the list of server keys you trust (address and fingerprint) are stored separately and are not encrypted.

:::caution
ShellLeap has no password reset. If you forget the master password, the vault can't be opened. Keep a [backup](/docs/reference/settings/#backup) and remember its passphrase.
:::

## The system keychain

If your computer has a system keychain (macOS Keychain, Windows, or a Linux keyring such as GNOME Keyring or KWallet), ShellLeap remembers the master password in it. You then aren't asked for it at every start.

If no keychain is found, the setup screen says so, and ShellLeap asks for the password each time it starts. On Linux without a keyring, ShellLeap does not store the password at all, because the fallback there is not real protection.

## Unlock

When ShellLeap needs the password, it shows **Unlock ShellLeap**. Type your master password and click **Unlock**.

After three wrong passwords in a row, each new try has to wait a little longer, up to a minute.

## Lock

Locking forgets the master password in the app, closes every session and shows the unlock screen. ShellLeap then stays locked until you type the password, even after a restart. The keychain does not unlock it for you.

You can lock ShellLeap in three ways:

- the lock button at the bottom of the sidebar;
- <kbd>Ctrl+Shift+L</kbd>, from anywhere in the app, the terminal included;
- **Settings → Security → Lock now**.

If sessions are connected, the sidebar button asks first: **Lock ShellLeap?**

## Lock automatically

In **Settings → Security**:

- **Lock when idle**: lock after 5, 15 or 30 minutes, or 1 hour, without keyboard or mouse use, or **Never**. The default is **After 15 minutes**. It never locks while a session is still printing output or a transfer is running.
- **Lock with the computer**: lock when your computer locks its screen or goes to sleep. On by default.

## Next steps

- [Add your first host](/docs/connecting/hosts-and-groups/), or [import them from your SSH config](/docs/connecting/import-ssh-config/).
- [Save a password or key in the Keychain](/docs/connecting/keychain/).
