import { type PipelineConfig, type ToolResult, flatten } from "./types.js";

export interface StepReport {
  id: string;
  tool: string;
  status: "ok" | "error" | "skipped";
  output?: unknown;
  ms: number;
}

export interface PipelineReport {
  pipeline: string;
  status: "ok" | "partial" | "failed";
  steps: StepReport[];
}

type Caller = (tool: string, args: Record<string, unknown>) => Promise<ToolResult>;

/**
 * Resolve {{input.x}} / {{steps.id}} / {{steps.id.path}} templates.
 * A string that is exactly one template is replaced by the raw value (keeping objects/numbers);
 * otherwise values are stringified into the surrounding text.
 */
export function render(value: unknown, ctx: Record<string, unknown>): unknown {
  if (typeof value === "string") {
    const whole = value.match(/^\{\{\s*([\w.-]+)\s*\}\}$/);
    if (whole) return lookup(ctx, whole[1]);
    return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, path: string) => {
      const v = lookup(ctx, path);
      return v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => render(v, ctx));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, ctx)]));
  }
  return value;
}

function lookup(ctx: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => (acc == null ? undefined : (acc as Record<string, unknown>)[key]), ctx);
}

/** Steps run in order; each step can consume earlier outputs. Optional steps may fail without aborting. */
export async function runPipeline(p: PipelineConfig, input: Record<string, unknown>, call: Caller): Promise<PipelineReport> {
  const ctx: Record<string, unknown> = { input, steps: {} };
  const steps: StepReport[] = [];
  let aborted = false;
  let anyError = false;

  for (const step of p.steps) {
    if (aborted) {
      steps.push({ id: step.id, tool: step.tool, status: "skipped", ms: 0 });
      continue;
    }
    const t0 = Date.now();
    const result = await call(step.tool, render(step.args ?? {}, ctx) as Record<string, unknown>);
    const output = flatten(result);
    const ok = !result.isError;
    (ctx.steps as Record<string, unknown>)[step.id] = output;
    steps.push({ id: step.id, tool: step.tool, status: ok ? "ok" : "error", output, ms: Date.now() - t0 });
    if (!ok) {
      anyError = true;
      if (!step.optional) aborted = true;
    }
  }
  return { pipeline: p.name, status: aborted ? "failed" : anyError ? "partial" : "ok", steps };
}
