#!/usr/bin/env bash
# Gluttony: everything from nothing. macOS or Linux (Windows: run inside WSL).
#   - checks git, Node 20+, Python 3, Rust (installs Rust and, with Homebrew, Node if missing)
#   - clones or updates Gluttony into ~/gluttony (override: GLUTTONY_DIR=/path)
#   - installs the engines (Ghidra, JDK wiring, Zword, Craft Anything) via install-engines.sh
#   - builds Gluttony, runs `doctor`, and registers it with Claude Code if `claude` is installed
set -uo pipefail

REPO="masatotakayo-ops/gluttony"
BRANCH="${GLUTTONY_BRANCH:-claude/clever-feynman-2pfacu}"
DIR="${GLUTTONY_DIR:-$HOME/gluttony}"

say()  { printf '\n\033[1;32m==>\033[0m \033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33mwarning:\033[0m %s\n' "$*" >&2; }
fail() { printf '\n\033[31mStopped:\033[0m %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

OS="$(uname -s)"
[ "$OS" = Darwin ] || [ "$OS" = Linux ] || fail "unsupported system $OS (on Windows, run this inside WSL)"

# ---------------------------------------------------------------- prerequisites
say "Checking prerequisites"
have git || fail "git is missing. macOS: run 'xcode-select --install'. Linux: install git with your package manager."
have curl || fail "curl is missing. Install it with your package manager."
have python3 || fail "python3 is missing. macOS: run 'xcode-select --install' or 'brew install python'. Linux: install python3."

node_ok() { have node && [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 20 ]; }
if ! node_ok; then
  if have brew; then
    say "Installing Node with Homebrew"
    brew install node || fail "brew install node failed"
  else
    fail "Node 20+ is needed. Install it from https://nodejs.org (or with your package manager), then run this again."
  fi
fi
echo "node $(node -v), python $(python3 -V 2>&1 | cut -d' ' -f2), git $(git --version | cut -d' ' -f3)"

if ! have cargo && [ -x "$HOME/.cargo/bin/cargo" ]; then export PATH="$HOME/.cargo/bin:$PATH"; fi
if ! have cargo; then
  say "Installing Rust (rustup, for building Zword and Craft Anything)"
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal || fail "Rust install failed"
  export PATH="$HOME/.cargo/bin:$PATH"
fi
echo "$(cargo --version)"

# ---------------------------------------------------------------- code
if [ -d "$DIR/.git" ]; then
  say "Updating Gluttony in $DIR"
  git -C "$DIR" fetch origin "$BRANCH" || fail "git fetch failed"
  git -C "$DIR" checkout "$BRANCH" 2>/dev/null || git -C "$DIR" checkout -b "$BRANCH" "origin/$BRANCH" || fail "could not switch to $BRANCH"
  git -C "$DIR" pull --ff-only origin "$BRANCH" || warn "could not fast-forward; using the local copy as is"
elif [ -e "$DIR" ]; then
  fail "$DIR already exists and is not a git checkout. Move it away or run with GLUTTONY_DIR=/another/path"
else
  say "Downloading Gluttony into $DIR"
  if have gh && gh auth status >/dev/null 2>&1; then
    gh repo clone "$REPO" "$DIR" -- -b "$BRANCH" || fail "gh repo clone failed"
  else
    git clone -b "$BRANCH" "https://github.com/$REPO.git" "$DIR" || fail "git clone failed.
If the repository is private, sign in first: install the GitHub CLI (https://cli.github.com),
run 'gh auth login', then run this again."
  fi
fi
cd "$DIR" || fail "cannot enter $DIR"

# ---------------------------------------------------------------- engines
say "Installing engines (Ghidra, Java wiring, Zword, Craft Anything)"
bash ./scripts/install-engines.sh || fail "engine setup failed (see the message above)"
# shellcheck disable=SC1091
[ -f "$HOME/.config/gluttony/env.sh" ] && . "$HOME/.config/gluttony/env.sh"

# ---------------------------------------------------------------- build
say "Building Gluttony"
npm install --no-fund --no-audit || fail "npm install failed"
npm run build || fail "build failed"

# ---------------------------------------------------------------- check
say "Checking every engine (the first run downloads Borer, REA and Rust Anything through npx, so it can take a minute)"
node dist/cli.js doctor
doctor_status=$?

# ---------------------------------------------------------------- connect to Claude Code
if have claude; then
  if claude mcp get gluttony >/dev/null 2>&1; then
    say "Gluttony is already registered with Claude Code"
  else
    say "Registering Gluttony with Claude Code"
    claude mcp add --scope user gluttony -- node "$DIR/dist/cli.js" serve || warn "could not register; run it yourself later"
  fi
fi

say "Finished"
cat <<EOF
Gluttony is in:   $DIR
Check engines:    cd "$DIR" && node dist/cli.js doctor
Compare engines:  cd "$DIR" && node dist/cli.js compare ~/zword/samples/<binary> <function>
Use from Claude:  claude mcp add --scope user gluttony -- node "$DIR/dist/cli.js" serve
Open a new terminal so the saved settings (GHIDRA_INSTALL_DIR, JAVA_HOME, PATH) load everywhere.
EOF
[ "$doctor_status" -eq 0 ] || warn "doctor reported an engine that did not start; its reason is listed above"
exit 0
