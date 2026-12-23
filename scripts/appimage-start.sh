#!/bin/bash
# Takes the place of the program inside the AppImage and starts it (see build-linux.sh).
#
# Chromium's sandbox needs a permission that an AppImage cannot give itself. Where Linux
# withholds it, as Ubuntu 24.04 and later do, the program ends before any of our own code
# runs, and a person who double-clicked the file sees nothing at all. This says what
# happened and what to do. It never turns the sandbox off.
program="$(dirname "$(readlink -f "$0")")/shell-leap.bin"

setting() { cat "/proc/sys/$1" 2>/dev/null; }
# A guess from the system's settings. An AppArmor profile that allows it changes the label.
probably_blocked() {
  [ "$(setting user/max_user_namespaces)" = 0 ] && return 0
  [ "$(setting kernel/unprivileged_userns_clone)" = 0 ] && return 0
  [ "$(setting kernel/apparmor_restrict_unprivileged_userns)" = 1 ] &&
    [ "$(cat /proc/self/attr/current 2>/dev/null)" = unconfined ]
}

# The MCP bridge runs without a window and needs no sandbox
if [ -n "$ELECTRON_RUN_AS_NODE" ] || ! probably_blocked; then
  exec "$program" "$@"
fi

# Only a guess, so try. Chromium stops itself with SIGTRAP (133) when it has no sandbox.
began=$SECONDS
"$program" "$@"
code=$?
if [ "$code" -ne 133 ] || [ $((SECONDS - began)) -gt 20 ]; then
  exit "$code"
fi

message="ShellLeap can't start from the AppImage on this system.

Linux is blocking the sandbox that keeps web content away from your files and keys. Ubuntu 24.04 and later do this for programs that were not installed from a package.

On Ubuntu, Debian and their relatives, install the .deb package instead. It sets up what is needed, and your saved servers stay:
https://github.com/shareefsakk2/shellleap/releases/latest

Please don't start ShellLeap with --no-sandbox: that removes the protection."

echo "$message" >&2
# Started from a file manager or a menu, nobody sees the text above
if [ ! -t 2 ] && [ -n "$DISPLAY$WAYLAND_DISPLAY" ]; then
  unset LD_LIBRARY_PATH
  if command -v zenity >/dev/null; then
    zenity --error --no-markup --width=520 --title="ShellLeap" --text="$message" 2>/dev/null
  elif command -v kdialog >/dev/null; then
    kdialog --title "ShellLeap" --error "$message" 2>/dev/null
  elif command -v notify-send >/dev/null; then
    notify-send -u critical "ShellLeap can't start from the AppImage" "Linux is blocking its sandbox. Install the .deb package from the releases page on GitHub instead." 2>/dev/null
  fi
fi
exit 1
