export type JsonSchema = Record<string, unknown>;

export interface EngineConfig {
  name: string;
  kind: "mcp" | "builtin";
  description?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  capabilities?: string[];
  enabled?: boolean;
  /** Milliseconds to wait for the engine to start and list its tools. */
  startupTimeoutMs?: number;
}

export interface PipelineStep {
  /** Key under which this step's result is stored, for use by later steps as {{steps.<id>}}. */
  id: string;
  /** Fully qualified tool name, e.g. "ghidra__functions" or "borer__decompile". */
  tool: string;
  /** Arguments; string values may contain {{input.x}} or {{steps.id}} templates. */
  args?: Record<string, unknown>;
  /** If true, a failure in this step does not abort the pipeline. */
  optional?: boolean;
}

export interface CompareLane {
  /** Steps run in order on one engine; the last step's output is that engine's answer. */
  steps: PipelineStep[];
  /**
   * Dotted path into the last step's output where the decompiled text lives (e.g. "items.0.c").
   * Omitted: Gluttony looks for a pseudocode/c/code/text field, or uses the output as text.
   */
  extract?: string;
}

export interface PipelineConfig {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
  /** Sequential mode: steps run one after another. */
  steps?: PipelineStep[];
  /**
   * Compare mode: one lane per engine, all lanes run concurrently, and their final outputs are
   * diffed (call targets, string literals, similarity, consensus).
   */
  lanes?: Record<string, CompareLane>;
}

export interface GluttonyConfig {
  /**
   * "lazy" exposes only Gluttony's meta-tools (search, describe, call...), keeping an agent's
   * context small even with hundreds of engine tools. "all" re-exports every engine tool directly.
   */
  exposeMode?: "lazy" | "all";
  engines: EngineConfig[];
  pipelines?: PipelineConfig[];
}

export interface ToolResult {
  content: Array<{ type: string; text?: string; [k: string]: unknown }>;
  isError?: boolean;
  structuredContent?: unknown;
}

export interface ToolDef {
  /** Fully qualified name: <engine>__<tool>. */
  name: string;
  engine: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface EngineStatus {
  name: string;
  kind: EngineConfig["kind"];
  state: "ready" | "failed" | "disabled";
  toolCount: number;
  capabilities: string[];
  error?: string;
}

export const SEP = "__";

export function textResult(value: unknown, isError = false): ToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: "text", text }], isError };
}

/** Collapse a tool result to text, parsing JSON where possible. */
export function flatten(r: ToolResult): unknown {
  if (r.structuredContent !== undefined) return r.structuredContent;
  const texts = r.content.filter((c) => c.type === "text").map((c) => c.text ?? "");
  const joined = texts.join("\n");
  try {
    return JSON.parse(joined);
  } catch {
    return joined;
  }
}
