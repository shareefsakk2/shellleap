#!/usr/bin/env bash
# Fails when a native file in a Linux package needs a newer glibc than we promise.
#
#   scripts/check-linux-glibc.sh <max glibc> <.deb | .AppImage | folder>...
#   scripts/check-linux-glibc.sh 2.35 dist/build/*.deb dist/build/*.AppImage
#
# Compiled modules (node-pty, ssh2) take on the glibc of the machine that built them.
# If that is newer than the user's, the module does not load: 1.2.5 needed glibc 2.42,
# so local terminals did not open on Ubuntu 24.04 (2.39) or Debian 12 (2.36).
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "usage: $0 <max glibc, e.g. 2.35> <.deb | .AppImage | folder>..." >&2
  exit 2
fi
max=$1
shift
for tool in readelf file; do
  command -v "$tool" >/dev/null || { echo "$tool is needed for this check" >&2; exit 2; }
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
failed=0
n=0

for pkg in "$@"; do
  n=$((n + 1))
  dir="$work/$n"
  mkdir "$dir"
  case "$pkg" in
    *.deb) dpkg-deb -x "$pkg" "$dir" ;;
    *.AppImage)
      cp "$pkg" "$dir/app.AppImage"
      chmod +x "$dir/app.AppImage"
      (cd "$dir" && ./app.AppImage --appimage-extract >/dev/null && rm app.AppImage)
      ;;
    *) dir=$pkg ;;
  esac

  echo "== $pkg (allowed: glibc $max or older)"
  modules=0
  while IFS= read -r -d '' f; do
    file -b "$f" | grep -q '^ELF' || continue
    case "$f" in *.node) modules=$((modules + 1)) ;; esac
    need=$(readelf -W -V "$f" 2>/dev/null | grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' | sed 's/^GLIBC_//' | sort -Vu | tail -1 || true)
    [ -n "$need" ] || continue
    if [ "$(printf '%s\n%s\n' "$need" "$max" | sort -V | tail -1)" = "$max" ]; then
      echo "  ok    $need  ${f#"$dir"/}"
    else
      echo "  FAIL  $need  ${f#"$dir"/}"
      failed=1
    fi
  done < <(find "$dir" -type f -print0 | sort -z)

  # A package without its compiled modules would otherwise pass unnoticed
  if [ "$modules" -eq 0 ]; then
    echo "  FAIL  no Linux .node modules found"
    failed=1
  fi
done

if [ "$failed" -ne 0 ]; then
  echo "A package needs a newer glibc than $max. Build it on an older Linux (see .github/workflows/release.yml)." >&2
  exit 1
fi
echo "All native files run on glibc $max."
