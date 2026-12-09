import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { packageRoot } from "../config.js";
import { type EngineConfig, type ToolResult, textResult } from "../types.js";
import type { Engine, LocalTool } from "./engine.js";

const binarySchema = {
  type: "string",
  description: "Absolute path to the binary (PE, ELF, Mach-O, raw...) to analyze.",
};

const TOOLS: LocalTool[] = [
  {
    name: "functions",
    description: "Run Ghidra auto-analysis on a binary and list every function (name, entry, size, signature).",
    inputSchema: { type: "object", properties: { binary: binarySchema }, required: ["binary"] },
  },
  {
    name: "decompile",
    description:
      "Decompile functions to C with Ghidra's decompiler. Give `function` (name or entry address) for one, or `limit` for the first N.",
    inputSchema: {
      type: "object",
      properties: {
        binary: binarySchema,
        function: { type: "string", description: "Function name or entry address." },
        limit: { type: "integer", minimum: 1, default: 25 },
      },
      required: ["binary"],
    },
  },
  {
    name: "strings",
    description: "List defined strings Ghidra found after analysis.",
    inputSchema: {
      type: "object",
      properties: { binary: binarySchema, minLength: { type: "integer", minimum: 1, default: 4 } },
      required: ["binary"],
    },
  },
];

/** Ghidra wrapped as a builtin engine, driven through support/analyzeHeadless. */
export class GhidraEngine implements Engine {
  private analyzeHeadless = "";

  constructor(readonly config: EngineConfig) {}

  async start(): Promise<void> {
    const home = this.config.env?.GHIDRA_INSTALL_DIR ?? process.env.GHIDRA_INSTALL_DIR;
    if (!home) throw new Error("GHIDRA_INSTALL_DIR is not set; point it at a Ghidra install to enable this engine");
    const script = join(home, "support", process.platform === "win32" ? "analyzeHeadless.bat" : "analyzeHeadless");
    if (!existsSync(script)) throw new Error(`analyzeHeadless not found at ${script}`);
    this.analyzeHeadless = script;
  }

  listTools(): LocalTool[] {
    return TOOLS;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const binary = typeof args.binary === "string" ? resolve(args.binary) : "";
    if (!binary || !existsSync(binary)) return textResult(`binary not found: ${String(args.binary)}`, true);

    let extra = "";
    if (name === "decompile") extra = args.function ? String(args.function) : String(args.limit ?? 25);
    else if (name === "strings") extra = String(args.minLength ?? 4);
    else if (name !== "functions") return textResult(`unknown ghidra tool: ${name}`, true);

    const work = await mkdtemp(join(tmpdir(), "gluttony-ghidra-"));
    const out = join(work, "out.json");
    try {
      const argv = [
        work, "proj",
        "-import", binary,
        "-overwrite",
        "-scriptPath", join(packageRoot, "scripts", "ghidra"),
        "-postScript", "GluttonyExport.java", name, out, ...(extra ? [extra] : []),
        "-deleteProject",
      ];
      const { code, log } = await run(this.analyzeHeadless, argv, this.config.env);
      if (!existsSync(out)) return textResult(`ghidra exited ${code} without output.\n${log.slice(-4000)}`, true);
      const json = JSON.parse(await readFile(out, "utf8"));
      return { content: [{ type: "text", text: JSON.stringify(json, null, 2) }], structuredContent: json };
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }

  async close(): Promise<void> {}
}

function run(cmd: string, argv: string[], env?: Record<string, string>): Promise<{ code: number; log: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, argv, { env: { ...process.env, ...(env ?? {}) } });
    let log = "";
    const keep = (b: Buffer) => (log = (log + b.toString()).slice(-20_000));
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    child.on("error", reject);
    child.on("close", (code) => resolvePromise({ code: code ?? -1, log }));
  });
}
