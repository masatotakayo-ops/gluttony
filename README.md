# Gluttony

One control plane that consumes reverse-engineering and rebuild engines and serves them to agents as a single MCP server and CLI. It can also decompile the same function with several engines at once and show where they agree.

```
            AI agent / MCP client  (Claude Code, Claude Desktop, ...)
                              │  one MCP connection
                     ┌────────▼─────────┐
                     │     GLUTTONY     │  catalog · search · call · fanout · pipelines
                     └──┬─────┬─────┬───┘
        ┌───────────────┘     │     └──────────────┬───────────────┐
   ┌────▼────┐  ┌─────────┐  ┌─────▼─────┐        ┌─────▼─────┐   ┌─────▼──────┐
   │  Borer  │  │  Zword  │  │    REA    │        │  Ghidra   │   │   Craft    │
   │ (MCP)   │  │  (MCP)  │  │  (MCP)    │        │ (headless)│   │  Anything  │
   └─────────┘  └─────────┘  └───────────┘        └───────────┘   └────────────┘
   binary RE,   whole-binary native/JS/.NET/       NSA decompiler   study → rebuild
   emulate      typed C      Android/web/firmware                   → verify
```

| Engine | What Gluttony gets from it | How it connects |
|---|---|---|
| [Borer](https://github.com/imjustprism/borer) | Load PE/ELF/Mach-O, disassemble, decompile (x86/ARM/RISC-V), emulate, crypto constants, xrefs, call graphs: 34 tools | MCP over stdio (`npx @imjustprism/borer`) |
| [Zword](https://github.com/sai2fast/zword) | Typed C decompilation backed by the original bytes, for ELF/PE/Mach-O, Apple firmware, .NET, DEX, Java and Wasm; xrefs, C++ classes, emulation, debugger | MCP over stdio (`zword-mcp`) |
| [REA](https://github.com/morluto/rea) | Native, JavaScript/Electron, .NET, Android, website and firmware analysis: 285 tools | MCP over stdio (`npx rea-agents mcp`) |
| [Ghidra](https://github.com/NationalSecurityAgency/ghidra) | Functions, decompile to C, strings | Built-in adapter over `analyzeHeadless` + `scripts/ghidra/GluttonyExport.java` |
| [Rust Anything](https://github.com/erkamyaman/rust-anything) | Port an app to Rust one function at a time, or a whole CLI/server behind a Rust front door. It records the original's behavior and gates the port on every case matching, plus fmt, clippy, tests and `unsafe`/stub checks. Supports TS/JS, Python, C, Go, Ruby, Java, Kotlin, PHP, C#, PowerShell and Swift: 34 tools | MCP over stdio (`npx rust-anything mcp`) |
| [Craft Anything](https://github.com/storytold/craft-anything) | Study a site/app/game/file, rebuild it, verify against the original: about 320 tools | MCP over stdio (`craft-anything-cli mcp`) |

Each engine runs as its own process. A missing or crashing engine is reported, and the other engines keep working.

## Quick start

```bash
npm install && npm run build
node dist/cli.js doctor          # shows which engines are up
```

Connect an agent to Gluttony:

```bash
claude mcp add gluttony -- node /path/to/gluttony/dist/cli.js serve
```

Enable every engine with one script (macOS or Linux; on Windows use WSL):

```bash
./scripts/install-engines.sh
```

The script:
- **JDK:** finds a JDK 25+, preferring 27.
- **Ghidra:** uses `GHIDRA_INSTALL_DIR` if it's 12.2+. Otherwise it downloads the latest release and checks its SHA-256.
- **Ghidra's Java setting:** sets `JAVA_HOME_OVERRIDE` in Ghidra's `support/launch.properties`, so Ghidra never prompts for Java.
- **Zword:** installs the prebuilt release, checksum-verified, or builds it with cargo.
- **Craft Anything:** builds it with cargo.
- **Environment:** writes `GHIDRA_INSTALL_DIR`, `JAVA_HOME` and `PATH` to `~/.config/gluttony/env.sh` and sources that file from your shell profile.

Re-running it is safe. To do the same by hand:
- **Borer, REA, Rust Anything**: these work out of the box through `npx`. For speed, install Borer natively and set `"command": "borer"`.
- **Zword**: install a release, or build it with `cargo install --locked --path . --bin zword --bin zword-mcp` (Rust 1.98+). It reads only files under its import root, so put the binaries to analyse in `~/zword/samples` or set `ZWORD_IMPORT_ROOT`. Zword's docs advise against using a home or project directory as the root. `ZWORD_STORE` moves its database, which defaults to `~/zword/store`.
- **Ghidra**: install Ghidra 12.2+ with JDK 25 and `export GHIDRA_INSTALL_DIR=/path/to/ghidra`. REA's native decompilation uses the same install.
- **Craft Anything**: build it from source so `craft-anything-cli` is on `PATH`.

Check the whole setup with real calls (26 PASS/WARN/FAIL checks: environment, build, every engine, a four-engine compare, the MCP server, Claude Code registration):

```bash
bash scripts/selftest.sh
```

## Tools the agent sees

By default `exposeMode` is `"lazy"`, so the agent sees 6 meta-tools rather than 600+ engine tools. This keeps its context small:

| Tool | Purpose |
|---|---|
| `gluttony__engines` | Engine status, tool counts, errors |
| `gluttony__search_tools` | Keyword search over every engine's tools |
| `gluttony__describe_tool` | A tool's full JSON schema |
| `gluttony__call` | Call any `<engine>__<tool>` |
| `gluttony__fanout` | Run several calls at once, e.g. decompile with Borer and Ghidra side by side |
| `gluttony__run_pipeline` | Run a multi-step pipeline from the config |

Set `"exposeMode": "all"` to re-export every engine tool directly as well.

## CLI

```bash
gluttony tools decompile                 # search the catalog
gluttony describe borer__decompile
gluttony call borer__load_binary '{"path":"/bin/ls"}' --only borer
gluttony run triage '{"binary":"/bin/ls","address":"0x6d30"}' --only borer
gluttony run dissect '{"binary":"/bin/ls","limit":10}'   # needs Ghidra
```

## Pipelines

Pipelines live in `gluttony.config.json`. Steps run in order against long-lived engine processes, so stateful engines such as Borer keep the loaded binary from one step to the next. Templates like `{{input.x}}` and `{{steps.<id>.field}}` pass data between steps, and a step marked `"optional": true` can fail without stopping the pipeline.

```json
{ "name": "triage", "steps": [
  { "id": "load", "tool": "borer__load_binary", "args": { "path": "{{input.binary}}" } },
  { "id": "functions", "tool": "borer__functions", "args": { "limit": 25 } },
  { "id": "entry", "tool": "borer__decompile", "args": { "address": "{{input.address}}" }, "optional": true }
]}
```

## Cross-engine comparison

```bash
gluttony compare ./app main          # by name
gluttony compare ./app 0x6d30        # by address
gluttony compare ./app main --json   # the full report
```

The `compare` pipeline decompiles one function with Borer, Ghidra, REA and Zword in parallel. It then compares what can be compared across decompiler dialects:

- **Consensus calls**: callees that two or more engines agree on. Spellings are normalized first, so `_malloc`, `__imp_malloc` and `malloc@plt` all match, and `sub_4da0` and `FUN_00004da0` both become `addr:4da0`.
- **Unique calls**: callees only one engine saw. These are worth checking by hand.
- **Shared strings and constants**, line counts, timings.
- **Pairwise similarity**: Jaccard overlap of the call sets and of the tokens.

An engine that cannot answer, for example because it is not installed or REA has no decompiler provider, is listed under `unavailable` with the reason. The other engines' results are still compared.

Engines load position-independent binaries at different image bases. Ghidra puts a PIE ELF at `0x100000`, while Borer uses `0`. When you compare by address, pass per-engine overrides as needed:

```bash
gluttony run compare '{"binary":"/abs/app","address":"0x6d30","ghidra_address":"0x106d30"}'
```

Compare pipelines are ordinary config. Each engine gets a lane of steps, and the last step's output is that engine's answer:

```json
{ "name": "compare", "lanes": {
  "borer":  { "steps": [ { "id": "load", "tool": "borer__load_binary", "args": { "path": "{{input.binary}}" } },
                         { "id": "d", "tool": "borer__decompile", "args": { "address": "{{input.borer_address || input.address || input.function}}" } } ] },
  "ghidra": { "extract": "items.0.c", "steps": [ { "id": "d", "tool": "ghidra__decompile", "args": { "binary": "{{input.binary}}", "function": "{{input.address || input.function}}" } } ] }
}}
```

Templates support `||` fallbacks. An argument whose template resolves to nothing is left out of the call.

Config strings in `command`, `args`, `env` and `cwd` expand `${VAR}`, `${VAR:-default}` (defaults may nest) and a leading `~/`.

### Example: entry point of `/bin/ls`, four engines

```
engine     status   ms      lines  calls  strings
borer      ok       72      4      2      0
ghidra     ok       16769   7      1      0
rea        ok       21742   7      1      0
zword      ok       8       9      2      0

consensus calls (2+ engines): halt, libc_start_main
functions 2+ engines mention: addr:4da0          <- main, passed to __libc_start_main
ghidra vs rea: calls 1, tokens 0.833             <- REA decompiles through Ghidra
```

Borer and Zword emit an explicit `halt`. Ghidra and REA render the same `hlt` as an infinite loop.

## Porting to Rust

Rust Anything plans and checks ports of source code to Rust. Get a plan with no model and no tokens:

```bash
gluttony run port-plan '{"root":"/abs/path/to/repo"}'
gluttony run port-plan '{"root":"/abs/path/to/app","whole_app":true}'   # a CLI or server
```

For example, on Gluttony's own source it found 11 files in 9 units: 6 ready to port and 3 to port with caution. It suggested starting with `config.ts`, `types.ts`, `compare.ts` and `pipeline.ts`. The porting itself (`rust__go`, `rust__record`, `rust__gate` and the rest) is driven by your agent through the same Gluttony connection.

## Building engines from source

All four decompiling engines have been built from source and run under Gluttony:

| Engine | Build | Notes |
|---|---|---|
| Zword | `cargo install --locked --path . --bin zword --bin zword-mcp` | Pins Rust 1.98.1 in `rust-toolchain.toml` |
| Craft Anything | `cargo install --locked --path apps/craft-anything-cli` | Rust 1.97+ |
| Ghidra 12.3 | `gradle -I gradle/support/fetchDependencies.gradle` then `gradle buildGhidra` | JDK 25+ (27 works) and Gradle 9.1+. Unzip `build/dist/ghidra_*.zip` and point `GHIDRA_INSTALL_DIR` at it. Set `JAVA_HOME` to the JDK so `analyzeHeadless` doesn't prompt for one. |

On a network where GitHub release and raw downloads are blocked, Ghidra's dependency fetch can be seeded:
- Copy the `ghidra-data` files from a git clone of the matching `Ghidra_<version>` tag into `dependencies/downloads/`. The fetch script still checks their SHA-256 hashes.
- Remove the Z3 entries and the optional `Ghidra/Extensions/SymbolicSummaryZ3` extension.
- If Maven Central rate-limits you (HTTP 429), run Gradle with `--max-workers=1`.

## Adding an engine

Any MCP server can become an engine with one config entry:

```json
{ "name": "myengine", "kind": "mcp", "command": "my-mcp-server", "args": [], "capabilities": ["..."] }
```

For tools that have no MCP server, implement `Engine` (`src/engines/engine.ts`) and register it in `BUILTINS` (`src/hub.ts`), as the Ghidra adapter does.

## Development

```bash
npm test        # spawns fake MCP engines and checks aggregation, isolation, fanout, pipelines and the end-to-end MCP server
npm run typecheck
```

## Licensing

Gluttony is MIT. It does not vendor engine code: each engine is a separate program under its own license (Borer: AGPL-3.0 or commercial; Zword: Apache-2.0; REA: MIT; Ghidra: Apache-2.0; Craft Anything: MIT/Apache-2.0). Commercial decompiler back-ends that REA can drive (IDA, Hopper, JEB) need their own licenses. Use these tools only on software you are authorized to analyze.
