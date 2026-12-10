import { type CompareReport, compareLanes, extractText } from "./compare.js";
import { type PipelineConfig, type PipelineStep, type ToolResult, flatten } from "./types.js";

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
  steps?: StepReport[];
  compare?: CompareReport;
}

type Caller = (tool: string, args: Record<string, unknown>) => Promise<ToolResult>;

const TEMPLATE = /\{\{\s*([\w.\-|\s]+?)\s*\}\}/g;
const WHOLE = /^\{\{\s*([\w.\-|\s]+?)\s*\}\}$/;

/**
 * Resolve {{input.x}} / {{steps.id.path}} templates, with fallbacks: {{input.a || input.b}}.
 * A string that is exactly one template becomes the raw value (objects and numbers kept).
 * An object key whose whole-template value is undefined is dropped, so optional inputs
 * simply leave the argument out.
 */
export function render(value: unknown, ctx: Record<string, unknown>): unknown {
  if (typeof value === "string") {
    const whole = value.match(WHOLE);
    if (whole) return resolveExpr(ctx, whole[1]);
    return value.replace(TEMPLATE, (_, expr: string) => {
      const v = resolveExpr(ctx, expr);
      return v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => render(v, ctx));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .map(([k, v]) => [k, render(v, ctx)] as const)
        .filter(([, v]) => v !== undefined),
    );
  }
  return value;
}

function resolveExpr(ctx: Record<string, unknown>, expr: string): unknown {
  for (const alt of expr.split("||")) {
    const v = lookup(ctx, alt.trim());
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return undefined;
}

function lookup(ctx: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((acc, key) => (acc == null ? undefined : (acc as Record<string, unknown>)[key]), ctx);
}

async function runSteps(
  steps: PipelineStep[],
  input: Record<string, unknown>,
  call: Caller,
): Promise<{ steps: StepReport[]; aborted: boolean; anyError: boolean }> {
  const ctx: Record<string, unknown> = { input, steps: {} };
  const out: StepReport[] = [];
  let aborted = false;
  let anyError = false;
  for (const step of steps) {
    if (aborted) {
      out.push({ id: step.id, tool: step.tool, status: "skipped", ms: 0 });
      continue;
    }
    const t0 = Date.now();
    const result = await call(step.tool, render(step.args ?? {}, ctx) as Record<string, unknown>);
    const output = flatten(result);
    const ok = !result.isError;
    (ctx.steps as Record<string, unknown>)[step.id] = output;
    out.push({ id: step.id, tool: step.tool, status: ok ? "ok" : "error", output, ms: Date.now() - t0 });
    if (!ok) {
      anyError = true;
      if (!step.optional) aborted = true;
    }
  }
  return { steps: out, aborted, anyError };
}

/**
 * Sequential pipelines run steps in order, each able to consume earlier outputs.
 * Compare pipelines run one lane per engine concurrently and diff the lanes' final outputs.
 */
export async function runPipeline(p: PipelineConfig, input: Record<string, unknown>, call: Caller): Promise<PipelineReport> {
  if (p.lanes && Object.keys(p.lanes).length) {
    const lanes = await Promise.all(
      Object.entries(p.lanes).map(async ([engine, lane]) => {
        const t0 = Date.now();
        const r = await runSteps(lane.steps, input, call);
        const last = r.steps[r.steps.length - 1];
        const failed = r.steps.find((s) => s.status === "error");
        const ok = !r.aborted && last?.status === "ok";
        const text = ok ? extractText(last.output, lane.extract) : undefined;
        return {
          engine,
          delta: laneDelta(input, engine),
          ms: Date.now() - t0,
          steps: r.steps,
          text: text || undefined,
          error: ok ? (text ? undefined : "final step produced no text") : errorText(failed?.output ?? last?.output),
        };
      }),
    );
    const compare = compareLanes(lanes);
    const n = compare.produced.length;
    return { pipeline: p.name, status: n >= 2 ? "ok" : n === 1 ? "partial" : "failed", compare };
  }

  const r = await runSteps(p.steps ?? [], input, call);
  return { pipeline: p.name, status: r.aborted ? "failed" : r.anyError ? "partial" : "ok", steps: r.steps };
}

/**
 * When the caller gives both `address` and `<engine>_address` as hex, their difference is that
 * engine's image-base offset, so its auto-named addresses can be mapped back for comparison.
 */
function laneDelta(input: Record<string, unknown>, engine: string): bigint {
  const hex = (v: unknown) => (typeof v === "string" && /^0x[0-9a-f]+$/i.test(v) ? BigInt(v) : undefined);
  const base = hex(input.address);
  const own = hex(input[`${engine}_address`]);
  return base !== undefined && own !== undefined ? own - base : 0n;
}

function errorText(output: unknown): string {
  if (output == null) return "no output";
  if (typeof output === "string") return output.slice(0, 600);
  const o = output as { error?: { message?: string } | string; message?: string };
  if (typeof o.error === "string") return o.error;
  return (o.error?.message ?? o.message ?? JSON.stringify(output)).slice(0, 600);
}
