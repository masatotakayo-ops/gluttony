/**
 * Cross-engine decompiler comparison. Each engine prints pseudocode in its own dialect, so
 * this compares what can be compared: which functions are called, which strings and constants
 * appear, rough size, and token overlap. Where two or more engines agree on a call, that is
 * evidence the call is real. A call only one engine sees deserves a closer look.
 */

export interface LaneInput {
  engine: string;
  /** This engine's image base minus the reference engine's; subtracted from its addresses. */
  delta?: bigint;
  ms: number;
  steps: unknown[];
  text?: string;
  error?: string;
}

export interface LaneMetrics {
  lines: number;
  chars: number;
  calls: string[];
  /** Functions referenced at all (called, passed as pointers, declared), normalized. */
  refs: string[];
  strings: string[];
  constants: string[];
}

export interface CompareReport {
  /** Engines that produced pseudocode. */
  produced: string[];
  /** Engines that could not, and why. */
  unavailable: Record<string, string>;
  lanes: Record<string, { ms: number; metrics?: LaneMetrics; text?: string; error?: string }>;
  /** Calls seen by at least two engines. */
  consensusCalls: string[];
  /** Calls only one engine saw. */
  uniqueCalls: Record<string, string[]>;
  /** Auto-named functions (sub_/FUN_...) that 2+ engines mention, even as pointers. */
  consensusRefs: string[];
  sharedStrings: string[];
  pairs: Array<{ a: string; b: string; callJaccard: number; tokenJaccard: number }>;
  summary: string;
}

const TEXT_KEYS = ["normalized_result", "pseudocode", "pseudo_code", "decompilation", "decompiled", "c", "code", "source", "text"];

/** Find the decompiled text inside a tool's output. */
export function extractText(output: unknown, path?: string): string {
  if (path) {
    const v = path.split(".").reduce<unknown>((acc, k) => (acc == null ? undefined : (acc as Record<string, unknown>)[k]), output);
    return typeof v === "string" ? v : v == null ? "" : JSON.stringify(v, null, 2);
  }
  if (typeof output === "string") return output;
  let best = "";
  const visit = (v: unknown, depth: number) => {
    if (depth > 8 || v == null || typeof v !== "object") return;
    for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
      if (typeof child === "string" && TEXT_KEYS.includes(k.toLowerCase()) && child.length > best.length) best = child;
      else visit(child, depth + 1);
    }
  };
  visit(output, 0);
  return best;
}

const NOT_CALLS = new Set([
  "if", "while", "for", "switch", "return", "sizeof", "do", "else", "case", "goto", "typeof", "defined",
  "void", "char", "short", "int", "long", "float", "double", "bool", "signed", "unsigned", "const", "volatile",
  "struct", "union", "enum", "byte", "word", "dword", "qword", "undefined", "undefined1", "undefined2",
  "undefined4", "undefined8", "code", "uint", "ulong", "ushort", "uchar", "longlong", "ulonglong",
]);
const INT_TYPE = /^u?int(8|16|32|64|128|ptr)?(_t)?$|^size_t$|^ssize_t$|^intptr_t$|^uintptr_t$/;

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .map((l) => l.replace(/\/\/.*$/, ""))
    .join("\n");
}

/**
 * Normalize a callee so different engines' spellings meet: leading underscores, import
 * prefixes and PLT suffixes go, and auto-names (sub_, FUN_, func_0x) become `addr:<hex>`.
 * Engines that load at different image bases will still disagree on auto-named addresses.
 */
const ALIASES: Record<string, string> = {
  x86_system_halt: "halt",
  hlt: "halt",
  halt: "halt",
  stack_chk_fail_local: "stack_chk_fail",
};

export function normalizeCall(name: string, delta = 0n): string {
  let n = name.replace(/^(__imp_|_imp_|imp\.|__imp__)/, "").replace(/(@plt|\.plt|@@.*|@\d+)$/, "");
  // Ghidra's pointer-to-import: PTR___libc_start_main_00122f98 -> __libc_start_main
  const ptr = n.match(/^PTR_(.+)_[0-9a-fA-F]{6,}$/);
  if (ptr) n = ptr[1];
  const auto = n.match(/^(?:sub_|FUN_|LAB_|func_|fcn\.|loc_)(?:0x)?([0-9a-fA-F]+)$/);
  if (auto) {
    const v = BigInt(`0x${auto[1]}`) - delta;
    return `addr:${(v < 0n ? 0n : v).toString(16)}`;
  }
  n = n.replace(/^_+/, "");
  return ALIASES[n.toLowerCase()] ?? n;
}

/**
 * A declaration or definition, not a call: `type name(...)` followed by `;`, `{` or nothing,
 * with only type-ish words before the name (no `=`, no `return`).
 */
const DECL = /^\s*(?:extern\s+|static\s+|inline\s+)*[A-Za-z_][\w\s*]*?[\s*]([A-Za-z_][\w:$.]*)\s*\((?:[^;=]*)\)\s*(?:;|\{)?\s*$/;
const NOT_TYPE_PREFIX = /\b(return|case|else|goto|do)\b/;
const AUTO_NAME = /\b(?:sub_|FUN_|LAB_|func_0x|fcn\.)[0-9A-Fa-f]+\b/g;
/** Ghidra-style call through a pointer: (*(code *)PTR_foo_00122f98)( */
const INDIRECT = /\(\s*\*\s*\(\s*code\s*\*\s*\)\s*([A-Za-z_][\w$.]*)\s*\)\s*\(/g;

export function analyze(text: string, delta = 0n): LaneMetrics {
  const code = stripComments(text);
  const calls = new Set<string>();
  for (const m of code.matchAll(INDIRECT)) calls.add(normalizeCall(m[1], delta));
  for (const line of code.split("\n")) {
    const decl = line.match(DECL);
    const declared = decl && !NOT_TYPE_PREFIX.test(line.slice(0, decl.index! + line.indexOf(decl[1]))) ? decl[1] : undefined;
    for (const m of line.matchAll(/\b([A-Za-z_][\w:$.]*)\s*\(/g)) {
      const raw = m[1];
      if (raw === declared && m.index === line.indexOf(declared)) continue;
      if (NOT_CALLS.has(raw.toLowerCase()) || INT_TYPE.test(raw)) continue;
      calls.add(normalizeCall(raw, delta));
    }
  }
  const refs = new Set<string>([...code.matchAll(AUTO_NAME)].map((m) => normalizeCall(m[0], delta)));
  const strings = new Set<string>();
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.){2,})"/g)) strings.add(m[1]);
  const constants = new Set<string>();
  for (const m of code.matchAll(/\b0x([0-9a-fA-F]{3,})\b/g)) constants.add(`0x${m[1].replace(/^0+/, "").toLowerCase()}`);
  const lines = code.split("\n").filter((l) => l.trim()).length;
  return { lines, chars: text.length, calls: [...calls].sort(), refs: [...refs].sort(), strings: [...strings].sort(), constants: [...constants].sort() };
}

function tokens(text: string): Set<string> {
  return new Set(stripComments(text).match(/[A-Za-z_]\w*|0x[0-9a-fA-F]+|\d+/g) ?? []);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return Math.round((inter / (a.size + b.size - inter)) * 1000) / 1000;
}

export function compareLanes(lanes: LaneInput[]): CompareReport {
  const report: CompareReport = {
    produced: [],
    unavailable: {},
    lanes: {},
    consensusCalls: [],
    uniqueCalls: {},
    consensusRefs: [],
    sharedStrings: [],
    pairs: [],
    summary: "",
  };
  const metrics = new Map<string, LaneMetrics>();
  for (const l of lanes) {
    if (l.text) {
      const m = analyze(l.text, l.delta ?? 0n);
      metrics.set(l.engine, m);
      report.produced.push(l.engine);
      report.lanes[l.engine] = { ms: l.ms, metrics: m, text: l.text };
    } else {
      report.unavailable[l.engine] = l.error ?? "no output";
      report.lanes[l.engine] = { ms: l.ms, error: l.error };
    }
  }

  const callVotes = new Map<string, string[]>();
  const stringVotes = new Map<string, number>();
  const refVotes = new Map<string, number>();
  for (const [engine, m] of metrics) {
    for (const r of m.refs) refVotes.set(r, (refVotes.get(r) ?? 0) + 1);
    for (const c of m.calls) callVotes.set(c, [...(callVotes.get(c) ?? []), engine]);
    for (const s of m.strings) stringVotes.set(s, (stringVotes.get(s) ?? 0) + 1);
  }
  for (const [call, voters] of callVotes) {
    if (voters.length >= 2) report.consensusCalls.push(call);
    else (report.uniqueCalls[voters[0]] ??= []).push(call);
  }
  report.consensusCalls.sort();
  report.consensusRefs = [...refVotes].filter(([, n]) => n >= 2).map(([r]) => r).sort();
  report.sharedStrings = [...stringVotes].filter(([, n]) => n >= 2).map(([s]) => s).sort();

  const names = [...metrics.keys()];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i];
      const b = names[j];
      report.pairs.push({
        a,
        b,
        callJaccard: jaccard(new Set(metrics.get(a)!.calls), new Set(metrics.get(b)!.calls)),
        tokenJaccard: jaccard(tokens(report.lanes[a].text!), tokens(report.lanes[b].text!)),
      });
    }
  }
  report.summary = summarize(report, metrics);
  return report;
}

function summarize(r: CompareReport, metrics: Map<string, LaneMetrics>): string {
  const rows = [`engine     status   ms      lines  calls  strings`];
  for (const [engine, lane] of Object.entries(r.lanes)) {
    const m = metrics.get(engine);
    rows.push(
      m
        ? `${engine.padEnd(10)} ok       ${String(lane.ms).padEnd(7)} ${String(m.lines).padEnd(6)} ${String(m.calls.length).padEnd(6)} ${m.strings.length}`
        : `${engine.padEnd(10)} n/a      ${String(lane.ms).padEnd(7)} ${(lane.error ?? "").split("\n")[0].slice(0, 90)}`,
    );
  }
  if (r.produced.length >= 2) {
    rows.push("", `consensus calls (2+ engines): ${r.consensusCalls.join(", ") || "none"}`);
    if (r.consensusRefs.length) rows.push(`functions 2+ engines mention: ${r.consensusRefs.join(", ")}`);
    for (const [e, calls] of Object.entries(r.uniqueCalls)) rows.push(`only ${e}: ${calls.join(", ")}`);
    for (const p of r.pairs) rows.push(`${p.a} vs ${p.b}: calls ${p.callJaccard}, tokens ${p.tokenJaccard}`);
  } else if (r.produced.length === 1) {
    rows.push("", `Only ${r.produced[0]} produced pseudocode, so there is nothing to compare against yet.`);
  }
  return rows.join("\n");
}
