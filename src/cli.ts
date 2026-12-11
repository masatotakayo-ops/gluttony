#!/usr/bin/env node
import { loadConfig, resolveConfigPath } from "./config.js";
import { Hub } from "./hub.js";
import { serve } from "./server.js";
import { resolve as resolvePath } from "node:path";
import type { PipelineReport } from "./pipeline.js";
import { flatten } from "./types.js";

const HELP = `gluttony: one control plane for Borer, REA, Ghidra and Craft Anything

Usage:
  gluttony serve                       Run as a single MCP server over stdio (point your agent here)
  gluttony doctor                      Start every engine and report what works
  gluttony tools [query]               Search the unified tool catalog
  gluttony describe <tool>             Show a tool's input schema
  gluttony call <tool> [json-args]     Call any tool, e.g. gluttony call ghidra__functions '{"binary":"/bin/ls"}'
  gluttony pipelines                   List configured pipelines
  gluttony run <pipeline> [json-input] Run a pipeline
  gluttony compare <binary> <function> Decompile one function with every engine and diff the results
                                       (function = name or 0x address; --json for the full report)

Options:
  --config <path>     Config file (default: $GLUTTONY_CONFIG or ./gluttony.config.json)
  --only <a,b>        Start only these engines (faster for one-off calls)
`;

function parse(argv: string[]) {
  const pos: string[] = [];
  const opts: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = "1";
    else if (a.startsWith("--")) opts[a.slice(2)] = argv[++i] ?? "";
    else pos.push(a);
  }
  return { pos, opts };
}

function json(s: string | undefined): Record<string, unknown> {
  if (!s) return {};
  try {
    return JSON.parse(s);
  } catch {
    throw new Error(`not valid JSON: ${s}`);
  }
}

async function main() {
  const { pos, opts } = parse(process.argv.slice(2));
  const [cmd, ...rest] = pos;
  if (!cmd || cmd === "help" || "help" in opts) {
    process.stdout.write(HELP);
    return;
  }

  const config = loadConfig(opts.config);
  const quiet = cmd !== "serve" && cmd !== "doctor";
  const hub = new Hub(config, quiet ? () => {} : undefined);
  const engineOfTool = (t?: string) => (t && t.includes("__") && !t.startsWith("gluttony__") ? [t.split("__")[0]] : undefined);
  const only = opts.only ? opts.only.split(",") : cmd === "call" || cmd === "describe" ? engineOfTool(rest[0]) : undefined;

  if (cmd === "pipelines") {
    for (const p of config.pipelines ?? []) {
      console.log(`${p.name}${p.description ? `: ${p.description}` : ""}`);
      for (const s of p.steps ?? []) console.log(`  ${s.id}: ${s.tool}${s.optional ? " (optional)" : ""}`);
      for (const [engine, lane] of Object.entries(p.lanes ?? {})) {
        console.log(`  [${engine}] ${lane.steps.map((s) => s.tool).join(" -> ")}`);
      }
    }
    return;
  }

  if (cmd === "serve") return serve(hub, hub.start(only));
  await hub.start(only);

  let exitCode = 0;
  try {
    switch (cmd) {
      case "doctor": {
        console.log(`config: ${resolveConfigPath(opts.config)}\n`);
        for (const s of hub.engineStatus()) {
          const mark = s.state === "ready" ? "OK  " : s.state === "disabled" ? "OFF " : "FAIL";
          console.log(`${mark} ${s.name.padEnd(10)} ${s.state === "ready" ? `${s.toolCount} tools` : s.state}`);
          if (s.error) console.log(`       ${s.error.replace(/\n/g, "\n       ")}`);
        }
        const total = hub.engineTools().length;
        console.log(`\n${total} engine tools + ${hub.metaTools().length} meta-tools available.`);
        exitCode = hub.engineStatus().some((s) => s.state === "failed") ? 1 : 0;
        break;
      }
      case "tools": {
        const r = await hub.callTool("gluttony__search_tools", { query: rest.join(" "), limit: 1000 });
        const { total, tools } = flatten(r) as { total: number; tools: { name: string; description: string }[] };
        for (const t of tools) console.log(`${t.name}\n    ${t.description.split("\n")[0].slice(0, 140)}`);
        console.log(`\n${total} tools`);
        break;
      }
      case "compare": {
        const [binary, fn] = rest;
        if (!binary || !fn) throw new Error("usage: gluttony compare <binary> <function>");
        const input: Record<string, unknown> = { binary: resolvePath(binary) };
        if (/^0x[0-9a-f]+$/i.test(fn)) input.address = fn;
        else input.function = fn;
        const r = await hub.callTool("gluttony__run_pipeline", { name: opts.pipeline || "compare", input });
        const report = flatten(r) as PipelineReport;
        if (opts.json || !report.compare) {
          console.log(typeof report === "string" ? report : JSON.stringify(report, null, 2));
        } else {
          console.log(report.compare.summary);
          for (const e of report.compare.produced) {
            console.log(`\n===== ${e} =====\n${report.compare.lanes[e].text!.trim()}`);
          }
        }
        exitCode = r.isError ? 1 : 0;
        break;
      }
      case "describe":
      case "call":
      case "run": {
        const r =
          cmd === "describe"
            ? await hub.callTool("gluttony__describe_tool", { tool: rest[0] })
            : cmd === "call"
              ? await hub.callTool(rest[0], json(rest[1]))
              : await hub.callTool("gluttony__run_pipeline", { name: rest[0], input: json(rest[1]) });
        const out = flatten(r);
        console.log(typeof out === "string" ? out : JSON.stringify(out, null, 2));
        exitCode = r.isError ? 1 : 0;
        break;
      }
      default:
        process.stderr.write(`unknown command: ${cmd}\n\n${HELP}`);
        exitCode = 2;
    }
  } finally {
    await hub.close();
  }
  process.exit(exitCode);
}

main().catch((err) => {
  process.stderr.write(`gluttony: ${(err as Error).message}\n`);
  process.exit(1);
});
