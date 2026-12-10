#!/usr/bin/env bash
# Set up Gluttony's engines on this machine (macOS or Linux; on Windows use WSL).
#
#   1. Find a JDK 25+ (prefers 27) and use it for Ghidra.
#   2. Point GHIDRA_INSTALL_DIR at a Ghidra 12.2+ install, downloading the latest release if needed,
#      and set Ghidra's JAVA_HOME_OVERRIDE so it never stops to ask for Java.
#   3. Install zword/zword-mcp and craft-anything-cli so they are on PATH.
#   4. Save GHIDRA_INSTALL_DIR, JAVA_HOME and PATH in ~/.config/gluttony/env.sh and source it
#      from your shell profile.
#
# Safe to re-run: anything already in place is kept.
# Options (environment variables):
#   GHIDRA_INSTALL_DIR=/path   use this Ghidra instead of finding or downloading one
#   JAVA_HOME=/path            use this JDK
#   GLUTTONY_HOME=/path        where downloads go (default ~/.local/share/gluttony)
#   SKIP_PROFILE=1             do not edit ~/.zshrc / ~/.bashrc
set -euo pipefail

GLUTTONY_HOME="${GLUTTONY_HOME:-$HOME/.local/share/gluttony}"
BIN_DIR="$HOME/.local/bin"
ENV_FILE="$HOME/.config/gluttony/env.sh"
MIN_GHIDRA="12.2"
mkdir -p "$GLUTTONY_HOME" "$BIN_DIR" "$(dirname "$ENV_FILE")"

say()  { printf '\033[1m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# version_ge A B: true if version A >= B (dotted numbers)
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }

sha256_of() {
  if have sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

# fetch URL FILE EXPECTED_SHA256 (empty = no checksum published; refuse)
fetch_verified() {
  local url="$1" out="$2" want="$3"
  [ -n "$want" ] || die "no SHA-256 published for $url; refusing to install it unverified"
  curl -fsSL --retry 3 -o "$out" "$url"
  local got; got="$(sha256_of "$out")"
  [ "$got" = "$want" ] || { rm -f "$out"; die "checksum mismatch for $url (got $got, want $want)"; }
}

# GitHub API helper: prints JSON for the latest release of OWNER/REPO
gh_latest() { curl -fsSL -H 'Accept: application/vnd.github+json' "https://api.github.com/repos/$1/releases/latest"; }

# json_asset JSON REGEX -> "name url sha256" of the first asset whose name matches REGEX.
# Uses the asset's GitHub `digest`; falls back to a 64-hex hash next to the name in the release notes.
json_asset() {
  printf '%s' "$1" | python3 -c '
import json, re, sys
rel = json.load(sys.stdin); pat = re.compile(sys.argv[1]); body = rel.get("body") or ""
for a in rel.get("assets", []):
    if pat.search(a["name"]):
        sha = (a.get("digest") or "").removeprefix("sha256:")
        if not sha:
            n = re.escape(a["name"])
            m = re.search(n + r"[^0-9a-fA-F]{0,200}([0-9a-fA-F]{64})", body) or re.search(r"([0-9a-fA-F]{64})[^0-9a-fA-F]{0,200}" + n, body)
            sha = m.group(1) if m else ""
        print(a["name"], a["browser_download_url"], sha.lower()); break
' "$2"
}

# ---------------------------------------------------------------- 1. JDK
java_major() { "$1/bin/java" -version 2>&1 | sed -nE 's/.*version "([0-9]+).*/\1/p' | head -n1; }

find_jdk() {
  local c
  local candidates=()
  [ -n "${JAVA_HOME:-}" ] && candidates+=("$JAVA_HOME")
  if [ -x /usr/libexec/java_home ]; then
    for v in 27 26 25; do c="$(/usr/libexec/java_home -v "$v" 2>/dev/null || true)"; [ -n "$c" ] && candidates+=("$c"); done
  fi
  for c in /usr/lib/jvm/*27* /usr/lib/jvm/*26* /usr/lib/jvm/*25* \
           /Library/Java/JavaVirtualMachines/*27*/Contents/Home /Library/Java/JavaVirtualMachines/*25*/Contents/Home \
           "$HOME"/.sdkman/candidates/java/27* "$HOME"/.sdkman/candidates/java/25* \
           "$HOME"/.jdks/*27* "$HOME"/.jdks/*25* /opt/*jdk*27* /opt/*jdk*25*; do
    [ -d "$c" ] && candidates+=("$c")
  done
  if have java; then
    c="$(java -XshowSettings:properties -version 2>&1 | sed -nE 's/^ *java.home = (.*)$/\1/p')"
    [ -n "$c" ] && candidates+=("$c")
  fi
  for c in "${candidates[@]}"; do
    [ -x "$c/bin/java" ] || continue
    local m; m="$(java_major "$c")"
    if [ -n "$m" ] && [ "$m" -ge 25 ]; then echo "$c"; return 0; fi
  done
  return 1
}

say "Looking for a JDK 25 or newer"
JDK="$(find_jdk)" || die "no JDK 25+ found. Install JDK 27 (https://jdk.java.net/27/) or set JAVA_HOME to it, then re-run."
say "Using JDK $(java_major "$JDK") at $JDK"

# ---------------------------------------------------------------- 2. Ghidra
ghidra_version() { sed -nE 's/^application.version=(.*)$/\1/p' "$1/Ghidra/application.properties" 2>/dev/null; }
valid_ghidra() { [ -x "$1/support/analyzeHeadless" ] && version_ge "$(ghidra_version "$1")" "$MIN_GHIDRA"; }

GHIDRA=""
for c in "${GHIDRA_INSTALL_DIR:-}" "$GLUTTONY_HOME"/ghidra_*; do
  if [ -n "$c" ] && valid_ghidra "$c"; then GHIDRA="$c"; fi
done
if [ -n "${GHIDRA_INSTALL_DIR:-}" ] && [ "$GHIDRA" != "$GHIDRA_INSTALL_DIR" ]; then
  warn "GHIDRA_INSTALL_DIR=$GHIDRA_INSTALL_DIR is not a Ghidra $MIN_GHIDRA+ install; looking elsewhere"
fi
if [ -z "$GHIDRA" ]; then
  say "Downloading the latest Ghidra release"
  rel="$(gh_latest NationalSecurityAgency/ghidra)" || die "could not reach the GitHub API"
  read -r name url sha <<<"$(json_asset "$rel" '^ghidra_.*_PUBLIC_.*\.zip$')"
  [ -n "${name:-}" ] || die "no Ghidra release archive found"
  fetch_verified "$url" "$GLUTTONY_HOME/$name" "$sha"
  (cd "$GLUTTONY_HOME" && unzip -q -o "$name" && rm -f "$name")
  GHIDRA="$(ls -d "$GLUTTONY_HOME"/ghidra_*_PUBLIC 2>/dev/null | sort -V | tail -n1)"
  valid_ghidra "$GHIDRA" || die "downloaded Ghidra at $GHIDRA is not $MIN_GHIDRA+"
fi
say "Using Ghidra $(ghidra_version "$GHIDRA") at $GHIDRA"

# Ghidra's own setting: launch with this JDK and never prompt for one.
props="$GHIDRA/support/launch.properties"
if [ -w "$props" ]; then
  if grep -q '^JAVA_HOME_OVERRIDE=' "$props"; then
    tmp="$(mktemp)"; sed "s|^JAVA_HOME_OVERRIDE=.*|JAVA_HOME_OVERRIDE=$JDK|" "$props" >"$tmp" && cat "$tmp" >"$props" && rm -f "$tmp"
  else
    printf '\nJAVA_HOME_OVERRIDE=%s\n' "$JDK" >>"$props"
  fi
  say "Set JAVA_HOME_OVERRIDE in $props"
else
  warn "$props is not writable; Ghidra will rely on JAVA_HOME"
fi

# ---------------------------------------------------------------- 3. Zword and Craft Anything
ensure_rust() {
  if ! have cargo; then
    [ -x "$HOME/.cargo/bin/cargo" ] && export PATH="$HOME/.cargo/bin:$PATH"
  fi
  have cargo || die "Rust is needed to build $1. Install it from https://rustup.rs and re-run."
}

target_triple() {
  local os arch; os="$(uname -s)"; arch="$(uname -m)"
  case "$arch" in arm64|aarch64) arch=aarch64 ;; x86_64|amd64) arch=x86_64 ;; *) return 1 ;; esac
  case "$os" in Linux) echo "$arch-unknown-linux-gnu" ;; Darwin) echo "$arch-apple-darwin" ;; *) return 1 ;; esac
}

if have zword-mcp && have zword; then
  say "zword already installed: $(command -v zword-mcp)"
else
  installed=""
  if triple="$(target_triple)" && rel="$(gh_latest sai2fast/zword 2>/dev/null)"; then
    read -r name url sha <<<"$(json_asset "$rel" "^zword-v.*-$triple\\.tar\\.gz\$" || true)"
    if [ -n "${name:-}" ] && [ -n "${sha:-}" ]; then
      say "Installing Zword prebuilt $name"
      tmpd="$(mktemp -d)"
      fetch_verified "$url" "$tmpd/$name" "$sha"
      tar -xzf "$tmpd/$name" -C "$tmpd"
      for b in zword zword-mcp; do
        f="$(find "$tmpd" -type f -name "$b" -perm -u+x | head -n1)"
        [ -n "$f" ] && install -m 0755 "$f" "$BIN_DIR/$b"
      done
      rm -rf "$tmpd"
      [ -x "$BIN_DIR/zword-mcp" ] && installed=1
    fi
  fi
  if [ -z "$installed" ]; then
    ensure_rust Zword
    say "Building Zword from source (Rust 1.98+; this takes a few minutes)"
    rustup toolchain install 1.98.1 --profile minimal >/dev/null 2>&1 || true
    tc=""; rustup run 1.98.1 cargo --version >/dev/null 2>&1 && tc="+1.98.1"
    cargo $tc install --locked --git https://github.com/sai2fast/zword --bin zword --bin zword-mcp zword
  fi
fi
mkdir -p "$HOME/zword/store" "$HOME/zword/samples"

if have craft-anything-cli; then
  say "craft-anything-cli already installed: $(command -v craft-anything-cli)"
else
  ensure_rust "Craft Anything"
  say "Building Craft Anything from source (Rust 1.97+; this takes a few minutes)"
  cargo install --locked --git https://github.com/storytold/craft-anything craft-anything-cli
fi

# ---------------------------------------------------------------- 4. Environment
cat >"$ENV_FILE" <<EOF
# Written by gluttony/scripts/install-engines.sh
export GHIDRA_INSTALL_DIR="$GHIDRA"
export JAVA_HOME="$JDK"
case ":\$PATH:" in *":$BIN_DIR:"*) ;; *) export PATH="$BIN_DIR:\$PATH" ;; esac
case ":\$PATH:" in *":$HOME/.cargo/bin:"*) ;; *) export PATH="$HOME/.cargo/bin:\$PATH" ;; esac
EOF
say "Wrote $ENV_FILE"

if [ -z "${SKIP_PROFILE:-}" ]; then
  line="[ -f \"$ENV_FILE\" ] && . \"$ENV_FILE\"  # gluttony"
  rcs=()
  for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do [ -f "$rc" ] && rcs+=("$rc"); done
  if [ ${#rcs[@]} -eq 0 ]; then
    case "$(basename "${SHELL:-bash}")" in zsh) rcs=("$HOME/.zshrc") ;; *) rcs=("$HOME/.bashrc") ;; esac
  fi
  for rc in "${rcs[@]}"; do
    grep -qF "# gluttony" "$rc" 2>/dev/null || { printf '\n%s\n' "$line" >>"$rc"; say "Added Gluttony env to $rc"; }
  done
fi

# shellcheck disable=SC1090
. "$ENV_FILE"
say "Done. Open a new terminal (or run: . $ENV_FILE), then check with: gluttony doctor"
for b in zword-mcp craft-anything-cli; do have "$b" || warn "$b is not on PATH yet"; done
