---
title: Activity log
description: See AI requests and agent actions, and check whether entries were changed.
---

ShellLeap records model requests and agent actions in an activity log on your computer.

If ShellLeap can't write to the log, for example because the disk is full, agents and AI tasks can't change anything until it can, and ShellLeap tells you. They can still read what you allowed, and that reading is then missing from the log.

## Watch it live

While agents work, the footer shows **Activity** next to **Stop all**. Click it to open the **Agent activity** panel:

- **Now** lists requests that are running, with what they run and on which server. A request waiting on a ShellLeap window from you is marked **Waiting for you**, and the footer button says how many are waiting.
- **Earlier** lists finished requests, with how long they took and why any were refused or failed.

The panel covers this session only and clears when ShellLeap locks. The activity log below is the permanent record.

## Open it

**Settings → AI and agents → Privacy → Activity log**:

- **View** opens the log in a window.
- **Export…** saves a copy.

In the window, **Filter by host, action or agent** narrows the list. The newest entries come first.

## What it shows

| Column | Meaning |
| --- | --- |
| **When** | Date and time |
| **Who** | **You** or **person** for your own choices, **AI task**, or the paired agent's name |
| **What** | The action, such as `tool:delete` or `agent:approval`, with details: the command, the path, the provider. Secrets in details are already redacted. |
| **Host** | The server, or **This computer** for a local terminal tab |
| **Result** | allowed, approved, denied, failed or info, with a reason when there is one |

Changes made under **Full control** are logged as `no window (Full control)`, so you can see what ran without asking.

## How it is protected

- Each entry is encrypted on its own with AES-256-GCM, with a key derived from your master password.
- Each entry carries a hash of the one before it, so a changed entry, or one removed from the middle, breaks the chain. Deleting the newest entries does not.
- If the chain is broken, the window says: "The log was changed outside ShellLeap: entries from number *n* on can't be trusted."

The log can only be read while ShellLeap is unlocked.
