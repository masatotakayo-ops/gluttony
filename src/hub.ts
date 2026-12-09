import type { Engine } from "./engines/engine.js";
import { GhidraEngine } from "./engines/ghidra.js";
import { McpEngine } from "./engines/mcp.js";
import { runPipeline } from "./pipeline.js";
import {
  type EngineConfig,
  type EngineStatus,
  type GluttonyConfig,
  SEP,
  type ToolDef,
  type ToolResult,
  flatten,
  textResult,
} from "./types.js";

export { flatten };

const BUILTINS: Record<string, new (c: EngineConfig) => Engine> = {
  ghidra: GhidraEngine,
};

export type Log = (msg: string) => void;

/** The hub owns every engine, the unified tool catalog, and Gluttony's own meta-tools. */
export class Hub {
  private engines = new Map<string, Engine>();
  private status = new Map<string, EngineStatus>();

  constructor(
    readonly config: GluttonyConfig,
    private log: Log = (m) => process.stderr.write(`[gluttony] ${m}\n`),
  ) {}

  createEngine(cfg: EngineConfig): Engine {
    if (cfg.kind === "mcp") return new McpEngine(cfg);
    const Ctor = BUILTINS[cfg.name];
    if (!Ctor) throw new Error(`no builtin engine named "${cfg.name}"`);
    return new Ctor(cfg);
  }

  /** Start all enabled engines in parallel. A failing engine never takes the others down. */
  async start(only?: string[]): Promise<void> {
    await Promise.all(
      this.config.engines.map(async (cfg) => {
        const base = { name: cfg.name, kind: cfg.kind, capabilities: cfg.capabilities ?? [], toolCount: 0 };
        if (cfg.enabled === false || (only && !only.includes(cfg.name))) {
          this.status.set(cfg.name, { ...base, state: "disabled" });
          return;
        }
        try {
          const engine = this.createEngine(cfg);
          await engine.start();
          this.engines.set(cfg.name, engine);
          this.status.set(cfg.name, { ...base, state: "ready", toolCount: engine.listTools().length });
          this.log(`${cfg.name}: ready (${engine.listTools().length} tools)`);
        } catch (err) {
          const error = (err as Error).message;
          this.status.set(cfg.name, { ...base, state: "failed", error });
          this.log(`${cfg.name}: failed: ${error.split("\n")[0]}`);
        }
      }),
    );
  }

  engineStatus(): EngineStatus[] {
    return this.config.engines.map((e) => this.status.get(e.name)!).filter(Boolean);
  }

  /** Every engine tool, namespaced as <engine>__<tool>. */
  engineTools(): ToolDef[] {
    const out: ToolDef[] = [];
    for (const [name, engine] of this.engines) {
      for (const t of engine.listTools()) {
        out.push({
          name: `${name}${SEP}${t.name}`,
          engine: name,
          description: `[${name}] ${t.description}`,
          inputSchema: t.inputSchema ?? { type: "object" },
        });
      }
    }
    return out;
  }

  /** Gluttony's own tools; always exposed. */
  metaTools(): ToolDef[] {
    const pipelines = this.config.pipelines ?? [];
    return [
      {
        name: "gluttony__engines",
        engine: "gluttony",
        description: "Status of every engine Gluttony has consumed: ready/failed/disabled, tool counts, capabilities, errors.",
        inputSchema: { type: "object", properties: {} },
      },
      {
        name: "gluttony__search_tools",
        engine: "gluttony",
        description:
          "Search the unified catalog of all engine tools by keyword (matches name and description). Returns names and descriptions; use gluttony__describe_tool for a schema.",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Space-separated keywords; all must match. Empty lists everything." },
            engine: { type: "string", description: "Limit to one engine." },
            limit: { type: "integer", minimum: 1, default: 50 },
          },
        },
      },
      {
        name: "gluttony__describe_tool",
        engine: "gluttony",
        description: "Full description and JSON input schema of one engine tool.",
        inputSchema: { type: "object", properties: { tool: { type: "string" } }, required: ["tool"] },
      },
      {
        name: "gluttony__call",
        engine: "gluttony",
        description: "Call any engine tool by its full name (e.g. ghidra__decompile) with JSON arguments.",
        inputSchema: {
          type: "object",
          properties: { tool: { type: "string" }, arguments: { type: "object" } },
          required: ["tool"],
        },
      },
      {
        name: "gluttony__fanout",
        engine: "gluttony",
        description:
          "Run several engine tool calls concurrently (e.g. decompile the same function with Ghidra and Borer) and return all results side by side.",
        inputSchema: {
          type: "object",
          properties: {
            calls: {
              type: "array",
              items: {
                type: "object",
                properties: { tool: { type: "string" }, arguments: { type: "object" } },
                required: ["tool"],
              },
            },
          },
          required: ["calls"],
        },
      },
      {
        name: "gluttony__run_pipeline",
        engine: "gluttony",
        description: `Run a named multi-engine pipeline from the config. Available: ${
          pipelines.map((p) => `${p.name}${p.description ? ` (${p.description})` : ""}`).join("; ") || "none"
        }.`,
        inputSchema: {
          type: "object",
          properties: {
            name: { type: "string", enum: pipelines.length ? pipelines.map((p) => p.name) : undefined },
            input: { type: "object" },
          },
          required: ["name"],
        },
      },
    ];
  }

  /** What an MCP client sees, depending on exposeMode. */
  exposedTools(): ToolDef[] {
    return this.config.exposeMode === "all" ? [...this.metaTools(), ...this.engineTools()] : this.metaTools();
  }

  async callTool(fullName: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    try {
      if (fullName.startsWith(`gluttony${SEP}`)) return await this.callMeta(fullName.slice(8 + SEP.length), args);
      const i = fullName.indexOf(SEP);
      if (i < 0) return textResult(`tool names look like <engine>${SEP}<tool>; got "${fullName}"`, true);
      const engineName = fullName.slice(0, i);
      const engine = this.engines.get(engineName);
      if (!engine) {
        const st = this.status.get(engineName);
        return textResult(
          st ? `engine "${engineName}" is ${st.state}${st.error ? `: ${st.error}` : ""}` : `unknown engine "${engineName}"`,
          true,
        );
      }
      return await engine.callTool(fullName.slice(i + SEP.length), args);
    } catch (err) {
      return textResult(`${fullName} failed: ${(err as Error).message}`, true);
    }
  }

  private async callMeta(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    switch (name) {
      case "engines":
        return textResult(this.engineStatus());
      case "search_tools": {
        const terms = String(args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const limit = Number(args.limit ?? 50);
        const hits = this.engineTools()
          .filter((t) => !args.engine || t.engine === args.engine)
          .filter((t) => terms.every((w) => `${t.name} ${t.description}`.toLowerCase().includes(w)));
        return textResult({
          total: hits.length,
          tools: hits.slice(0, limit).map((t) => ({ name: t.name, description: t.description.slice(0, 300) })),
        });
      }
      case "describe_tool": {
        const t = this.engineTools().find((x) => x.name === args.tool);
        return t ? textResult(t) : textResult(`no tool named "${String(args.tool)}"`, true);
      }
      case "call":
        if (String(args.tool).startsWith(`gluttony${SEP}`)) return textResult("gluttony__call cannot call meta-tools", true);
        return this.callTool(String(args.tool), (args.arguments as Record<string, unknown>) ?? {});
      case "fanout": {
        const calls = (args.calls as Array<{ tool: string; arguments?: Record<string, unknown> }>) ?? [];
        const results = await Promise.all(
          calls.map(async (c) => ({ tool: c.tool, result: await this.callTool(c.tool, c.arguments ?? {}) })),
        );
        return textResult(
          results.map((r) => ({ tool: r.tool, isError: Boolean(r.result.isError), output: flatten(r.result) })),
          results.every((r) => r.result.isError),
        );
      }
      case "run_pipeline": {
        const p = (this.config.pipelines ?? []).find((x) => x.name === args.name);
        if (!p) return textResult(`no pipeline named "${String(args.name)}"`, true);
        const report = await runPipeline(p, (args.input as Record<string, unknown>) ?? {}, (t, a) => this.callTool(t, a));
        return textResult(report, report.status === "failed");
      }
      default:
        return textResult(`unknown meta-tool gluttony__${name}`, true);
    }
  }

  async close(): Promise<void> {
    await Promise.all([...this.engines.values()].map((e) => e.close()));
    this.engines.clear();
  }
}
