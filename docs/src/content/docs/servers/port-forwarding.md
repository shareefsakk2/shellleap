---
title: Port forwarding
description: Forward local, remote and dynamic (SOCKS) ports over an SSH connection.
---

Port forwards are saved on a host. They start when you open an SSH terminal on that host, and stop when the session closes.

## Add a forward

1. Edit the host.
2. Under **Network and tunneling → Port forwards**, click **Local**, **Remote** or **SOCKS**.
3. Fill in the ports and host, and click **Save host**.

Each row explains itself in plain words under the fields. **Remove port forward** deletes a row.

## Local

A port on your computer reaches a host and port as seen from the server.

Example: port `8080` on this computer, destination `localhost:80`. Then `localhost:8080` on this computer reaches port 80 on the server. Use it to reach a database or admin page that only listens on the server.

The local port listens on `127.0.0.1` only, so other computers on your network can't use it.

## Remote

A port on the server reaches a host and port on your computer.

Example: server port `9000`, destination `localhost:3000`. Then port 9000 on the server reaches port 3000 on this computer. Use it to show the server something that runs on your machine.

The server-side port is bound to the server's `127.0.0.1`.

## SOCKS (dynamic)

A SOCKS5 proxy on your computer, for example on `localhost:1080`. Point a browser or tool at it to browse from the server. It has no password and only listens on `127.0.0.1`.

## Status

The status bar shows how many forwards the active tab has, for example **2 forwards**. If some failed, it says **1 of 2 forwards failed** in red. Hover over it to see each forward and its error.

Common errors:

- `Port 8080 is already in use on this computer`: pick another local port, or stop what uses it.
- `Server refused port 9000: …`: the server would not open that remote port. The server's `sshd_config` may not allow remote forwards.

## From your SSH config

[Import from SSH config](/docs/connecting/import-ssh-config/) brings in `LocalForward`, `RemoteForward` and `DynamicForward` lines.
