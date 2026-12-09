# Gluttony

One control plane that consumes reverse-engineering and rebuild engines and serves them to agents as a single MCP server and CLI.

```
            AI agent / MCP client  (Claude Code, Claude Desktop, ...)
                              │  one MCP connection
                     ┌────────▼─────────┐
                     │     GLUTTONY     │  catalog · search · call · fanout · pipelines
                     └──┬─────┬─────┬───┘
        ┌───────────────┘     │     └──────────────┬───────────────┐
   ┌────▼────┐          ┌─────▼─────┐        ┌─────▼─────┐   ┌─────▼──────┐
   │  Borer  │          │    REA    │        │  Ghidra   │   │   Craft    │
   │ (MCP)   │          │  (MCP)    │        │ (headless)│   │  Anything  │
   └─────────┘          └───────────┘        └───────────┘   └────────────┘
   binary RE, decompile  native/JS/.NET/       NSA decompiler   study → rebuild
   emulate, crypto       Android/web/firmware                   → verify
```

| Engine | What Gluttony gets from it | How it connects |
|---|---|---|
| [Borer](https://github.com/imjustprism/borer) | Load PE/ELF/Mach-O, disassemble, decompile (x86/ARM/RISC-V), emulate, crypto constants, xrefs, call graphs: 34 tools | MCP over stdio (`npx @imjustprism/borer`) |
| [REA](https://github.com/morluto/rea) | Native, JavaScript/Electron, .NET, Android, website and firmware analysis: 285 tools | MCP over stdio (`npx rea-agents mcp`) |
| [Ghidra](https://github.com/NationalSecurityAgency/ghidra) | Functions, decompile to C, strings | Built-in adapter over `analyzeHeadless` + `scripts/ghidra/GluttonyExport.java` |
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

Enabling every engine:
- **Borer, REA**: these work out of the box through `npx`. For speed, install Borer natively and set `"command": "borer"`.
- **Ghidra**: install Ghidra (JDK 21+) and `export GHIDRA_INSTALL_DIR=/path/to/ghidra`.
- **Craft Anything**: build it from source so `craft-anything-cli` is on `PATH`.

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

Gluttony is MIT. It does not vendor engine code: each engine is a separate program under its own license (Borer: AGPL-3.0 or commercial; REA: MIT; Ghidra: Apache-2.0; Craft Anything: MIT/Apache-2.0). Commercial decompiler back-ends that REA can drive (IDA, Hopper, JEB) need their own licenses. Use these tools only on software you are authorized to analyze.
