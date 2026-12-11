#!/usr/bin/env bash
# Gluttony self-test: checks the setup end to end with real calls and prints PASS / WARN / FAIL.
# Run from anywhere: bash ~/gluttony/scripts/selftest.sh   (GLUTTONY_DIR=/path to override)
set -uo pipefail

DIR="${GLUTTONY_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
ENV_FILE="$HOME/.config/gluttony/env.sh"
SAMPLES="${ZWORD_IMPORT_ROOT:-$HOME/zword/samples}"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && . "$ENV_FILE"
cd "$DIR" || { echo "FAIL  Gluttony folder not found at $DIR"; exit 1; }

PASS=0; WARN=0; FAIL=0; RESULTS=()
result() { # result PASS|WARN|FAIL "name" "detail"
  local mark; case "$1" in PASS) mark=$'\033[32mPASS\033[0m'; PASS=$((PASS+1)) ;; WARN) mark=$'\033[33mWARN\033[0m'; WARN=$((WARN+1)) ;; *) mark=$'\033[31mFAIL\033[0m'; FAIL=$((FAIL+1)) ;; esac
  printf '%s  %-34s %s\n' "$mark" "$2" "${3:-}"
  RESULTS+=("$1  $2  ${3:-}")
}
have() { command -v "$1" >/dev/null 2>&1; }
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }
cli() { node "$DIR/dist/cli.js" "$@" 2>"$WORK/stderr"; }
first_err() { tr '\n' ' ' <"$WORK/out" | cut -c1-140; }

echo "Gluttony self-test  ($(uname -sm), $(date '+%Y-%m-%d %H:%M'))"
echo "folder: $DIR"
echo

# ---------------------------------------------------------------- 1. environment
echo "1. Environment"
if have node && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]; then result PASS "Node 20+" "$(node -v)"; else result FAIL "Node 20+" "missing or too old"; fi
if [ -f "$ENV_FILE" ]; then result PASS "Saved settings file" "$ENV_FILE"; else result FAIL "Saved settings file" "$ENV_FILE missing: run scripts/install-engines.sh"; fi
if grep -qs '# gluttony' "$HOME/.zshrc" "$HOME/.bashrc"; then result PASS "Shell profile loads settings"; else result WARN "Shell profile loads settings" "not in ~/.zshrc or ~/.bashrc"; fi

jmaj=""
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ]; then
  jmaj="$("$JAVA_HOME/bin/java" -version 2>&1 | sed -nE 's/.*version "([0-9]+).*/\1/p' | head -n1)"
fi
if [ -n "$jmaj" ] && [ "$jmaj" -ge 25 ]; then result PASS "JAVA_HOME is JDK 25+" "JDK $jmaj at $JAVA_HOME"; else result FAIL "JAVA_HOME is JDK 25+" "JAVA_HOME=${JAVA_HOME:-unset} (JDK ${jmaj:-?})"; fi

gver="$(sed -nE 's/^application.version=(.*)$/\1/p' "${GHIDRA_INSTALL_DIR:-/nonexistent}/Ghidra/application.properties" 2>/dev/null)"
if [ -n "$gver" ] && version_ge "$gver" 12.2 && [ -x "$GHIDRA_INSTALL_DIR/support/analyzeHeadless" ]; then
  result PASS "GHIDRA_INSTALL_DIR is 12.2+" "Ghidra $gver"
else
  result FAIL "GHIDRA_INSTALL_DIR is 12.2+" "GHIDRA_INSTALL_DIR=${GHIDRA_INSTALL_DIR:-unset} (version ${gver:-none})"
fi
ov="$(sed -nE 's/^JAVA_HOME_OVERRIDE=(.*)$/\1/p' "${GHIDRA_INSTALL_DIR:-/nonexistent}/support/launch.properties" 2>/dev/null)"
if [ -n "$ov" ] && [ -x "$ov/bin/java" ]; then result PASS "Ghidra won't prompt for Java" "JAVA_HOME_OVERRIDE=$ov"; else result WARN "Ghidra won't prompt for Java" "JAVA_HOME_OVERRIDE not set; relies on JAVA_HOME"; fi

for b in zword zword-mcp craft-anything-cli; do
  if have "$b"; then result PASS "$b on PATH" "$(command -v "$b")"; else result FAIL "$b on PATH" "not found"; fi
done
echo

# ---------------------------------------------------------------- 2. build
echo "2. Gluttony build"
if [ -f "$DIR/dist/cli.js" ]; then result PASS "Built (dist/cli.js)"; else result FAIL "Built (dist/cli.js)" "run: npm install && npm run build"; fi
if npm test --silent >"$WORK/out" 2>&1; then
  result PASS "Unit tests" "$(grep -E '^# pass' "$WORK/out" | awk '{print $3}') passed"
else
  result FAIL "Unit tests" "$(grep -E '^# (pass|fail)' "$WORK/out" | tr '\n' ' ')"
fi
echo

# ---------------------------------------------------------------- 3. engines start
echo "3. Engines start (first run may download Borer, REA and Rust Anything)"
cli doctor >"$WORK/doctor" 2>&1
for e in borer zword rea craft rust ghidra; do
  line="$(grep -E "^(OK|FAIL|OFF) +$e " "$WORK/doctor" | head -n1)"
  case "$line" in
    OK*) result PASS "$e starts" "$(echo "$line" | awk '{print $3, $4}')" ;;
    "") result FAIL "$e starts" "not in doctor output" ;;
    *) result FAIL "$e starts" "$(grep -A1 -E "^FAIL +$e " "$WORK/doctor" | tail -n1 | sed 's/^ *//' | cut -c1-140)" ;;
  esac
done
echo

# ---------------------------------------------------------------- 4. test binary
echo "4. Real calls"
mkdir -p "$SAMPLES"
BIN="$SAMPLES/gluttony-selftest"
cat >"$WORK/selftest.c" <<'EOF'
#include <stdio.h>
#include <string.h>
static int checksum(const char *s) { int h = 7; while (*s) h = h * 31 + *s++; return h; }
int main(int argc, char **argv) {
  const char *msg = argc > 1 ? argv[1] : "gluttony self-test";
  printf("%s %d\n", msg, checksum(msg));
  return (int)strlen(msg) == 0;
}
EOF
if have cc && cc -O0 -o "$BIN" "$WORK/selftest.c" 2>"$WORK/out"; then
  result PASS "Test binary compiled" "$BIN"
  if "$BIN" >/dev/null; then :; fi
else
  cp /bin/ls "$BIN" && result WARN "Test binary compiled" "no C compiler; using a copy of /bin/ls (compare by name skipped)"
  NOCC=1
fi

call() { # call ENGINE TOOL JSON LABEL
  if cli call "$2" "$3" --only "$1" >"$WORK/out"; then result PASS "$4" "$(head -c 300 "$WORK/out" | tr '\n' ' ' | cut -c1-90)"
  else result FAIL "$4" "$(first_err)"; fi
}
call borer borer__load_binary "{\"path\":\"$BIN\"}" "borer loads a binary"
call zword zword__inspect_artifact "{\"path\":\"$BIN\"}" "zword inspects a binary"
call rea rea__open_binary "{\"path\":\"$BIN\"}" "rea opens a binary"
call craft craft__list_toolsets "{}" "craft lists its toolsets"
mkdir -p "$WORK/portme" && cp "$WORK/selftest.c" "$WORK/portme/selftest.c"
if cli call rust__analyze "{\"root\":\"$WORK/portme\",\"lang\":\"c\"}" --only rust >"$WORK/out" && \
   u="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["summary"]["units"])' "$WORK/out" 2>/dev/null)" && [ "${u:-0}" -gt 0 ]; then
  result PASS "rust plans a Rust port" "$u units in the test program"
else
  result FAIL "rust plans a Rust port" "$(first_err)"
fi
if cli call ghidra__functions "{\"binary\":\"$BIN\"}" --only ghidra >"$WORK/out" && \
   n="$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["items"]))' "$WORK/out" 2>/dev/null)" && [ "${n:-0}" -gt 0 ]; then
  result PASS "ghidra analyzes a binary" "$n functions, no Java prompt"
else
  result FAIL "ghidra analyzes a binary" "$(first_err)"
fi
echo

# ---------------------------------------------------------------- 5. cross-engine compare
echo "5. Cross-engine compare (Ghidra and REA take ~40 s each)"
if [ -z "${NOCC:-}" ]; then
  best=""; bestn=0
  for name in main _main; do
    cli run compare "{\"binary\":\"$BIN\",\"function\":\"$name\"}" >"$WORK/cmp-$name.json" || true
    n="$(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))["compare"]["produced"]))' "$WORK/cmp-$name.json" 2>/dev/null || echo 0)"
    if [ "$n" -gt "$bestn" ]; then best="$name"; bestn="$n"; fi
    [ "$n" -ge 4 ] && break
  done
  if [ -n "$best" ]; then
    python3 - "$WORK/cmp-$best.json" "$best" <<'PY' >"$WORK/cmpsum"
import json, sys
c = json.load(open(sys.argv[1]))["compare"]
calls = set(c["consensusCalls"])
print("produced=" + ",".join(sorted(c["produced"])))
print("missing=" + ";".join(f"{k}: {v.splitlines()[0][:80]}" for k, v in c["unavailable"].items()))
print("expected=" + ("yes" if {"printf", "strlen"} <= calls else "no"))
print("consensus=" + ",".join(sorted(calls)))
PY
    produced="$(sed -n 's/^produced=//p' "$WORK/cmpsum")"; missing="$(sed -n 's/^missing=//p' "$WORK/cmpsum")"
    if [ "$bestn" -ge 4 ]; then result PASS "All 4 decompilers answer" "$produced (function $best)"
    else result FAIL "All 4 decompilers answer" "$bestn/4: $missing"; fi
    if [ "$(sed -n 's/^expected=//p' "$WORK/cmpsum")" = yes ]; then
      result PASS "Engines agree on main's calls" "$(sed -n 's/^consensus=//p' "$WORK/cmpsum")"
    else
      result FAIL "Engines agree on main's calls" "consensus: $(sed -n 's/^consensus=//p' "$WORK/cmpsum")"
    fi
  else
    result FAIL "All 4 decompilers answer" "compare produced no output"
  fi
else
  result WARN "Cross-engine compare" "skipped: needs a C compiler (macOS: xcode-select --install)"
fi
echo

# ---------------------------------------------------------------- 6. MCP server and Claude Code
echo "6. MCP server"
if node --input-type=module -e '
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
const c = new Client({ name: "selftest", version: "0" });
await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/cli.js", "serve"], env: process.env, stderr: "ignore" }));
const t0 = Date.now();
const { tools } = await c.listTools();
if (Date.now() - t0 > 5000) throw new Error("tools/list took over 5 s");
const r = await c.callTool({ name: "gluttony__engines", arguments: {} });
const ready = JSON.parse(r.content[0].text).filter((e) => e.state === "ready").length;
console.log(`${tools.length} tools exposed, ${ready} engines ready`);
await c.close(); process.exit(ready >= 6 ? 0 : 1);
' >"$WORK/out" 2>&1; then result PASS "gluttony serve answers MCP" "$(cat "$WORK/out")"; else result FAIL "gluttony serve answers MCP" "$(first_err)"; fi
if have claude; then
  if claude mcp get gluttony >"$WORK/out" 2>&1; then result PASS "Registered in Claude Code" "claude mcp get gluttony"
  else result WARN "Registered in Claude Code" "run: claude mcp add --scope user gluttony -- node \"$DIR/dist/cli.js\" serve"; fi
else
  result WARN "Registered in Claude Code" "Claude Code CLI not installed here"
fi

# ---------------------------------------------------------------- summary
echo
echo "================ SUMMARY: $PASS passed, $WARN warnings, $FAIL failed ================"
for r in "${RESULTS[@]}"; do case "$r" in FAIL*|WARN*) echo "$r" ;; esac; done
[ "$FAIL" -eq 0 ] && echo "Everything is set up correctly." || echo "Paste this output to Claude to fix the failures."
exit $((FAIL > 0))
