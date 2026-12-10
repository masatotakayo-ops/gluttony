import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyze, compareLanes, extractText, normalizeCall } from "../src/compare.js";
import { expandVars } from "../src/config.js";
import { Hub } from "../src/hub.js";
import { render } from "../src/pipeline.js";
import { type GluttonyConfig, flatten } from "../src/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const tsx = join(resolve(here, ".."), "node_modules", ".bin", "tsx");
const fixture = join(here, "fixtures", "fake-engine.ts");

test("normalizeCall makes engine spellings meet", () => {
  assert.equal(normalizeCall("sub_4da0"), "addr:4da0");
  assert.equal(normalizeCall("FUN_00104da0"), "addr:104da0");
  assert.equal(normalizeCall("__imp_CreateFileW"), "CreateFileW");
  assert.equal(normalizeCall("_malloc"), "malloc");
  assert.equal(normalizeCall("printf@plt"), "printf");
});

test("analyze ignores comments, keywords and casts", () => {
  const m = analyze(`// note: call(fake)
# evidence: x
int f(void) {
  if (x) { foo((uint64_t)bar(0x1234)); }
  /* baz() */ return sizeof(int) + puts("hi there");
}`);
  assert.deepEqual(m.calls, ["bar", "foo", "puts"]);
  assert.deepEqual(m.strings, ["hi there"]);
  assert.deepEqual(m.constants, ["0x1234"]);
});

test("declarations, definitions and pointer args are refs, not calls", () => {
  const m = analyze(`extern uint64_t sub_4da0(uint64_t, uint64_t);
uint64_t sub_6d30(uint64_t rdi, void (*)(void) rdx) {
  x = helper(1);
  return wrap(2);
  __libc_start_main(sub_4da0, v2);
  __x86_system_halt();
}`);
  assert.deepEqual(m.calls, ["halt", "helper", "libc_start_main", "wrap"]);
  assert.deepEqual(m.refs, ["addr:4da0", "addr:6d30"]);
});

test("Ghidra indirect calls and rebased labels line up with other engines", () => {
  const g = analyze(`(*(code *)PTR___libc_start_main_00122f98)(&LAB_00104da0,param_2);`, 0x100000n);
  assert.deepEqual(g.calls, ["libc_start_main"]);
  assert.deepEqual(g.refs, ["addr:4da0"]);
  const r = compareLanes([
    { engine: "borer", ms: 1, steps: [], text: "__libc_start_main(sub_4da0, x);" },
    { engine: "ghidra", ms: 1, steps: [], delta: 0x100000n, text: "(*(code *)PTR___libc_start_main_00122f98)(&LAB_00104da0,p);" },
  ]);
  assert.deepEqual(r.consensusCalls, ["libc_start_main"]);
  assert.deepEqual(r.consensusRefs, ["addr:4da0"]);
});

test("extractText finds pseudocode in structured output", () => {
  assert.equal(extractText({ items: [{ c: "int a;" }] }, "items.0.c"), "int a;");
  assert.equal(extractText({ result: { pseudocode: "void b(void);", name: "b" } }), "void b(void);");
  assert.equal(extractText("plain"), "plain");
});

test("compareLanes reports consensus, unique calls and unavailable engines", () => {
  const r = compareLanes([
    { engine: "a", ms: 1, steps: [], text: "x() { malloc(1); free(p); sub_10(); }" },
    { engine: "b", ms: 1, steps: [], text: "x() { _malloc(1); free(p); FUN_00000010(); log_it(); }" },
    { engine: "c", ms: 1, steps: [], error: "provider_unavailable" },
  ]);
  assert.deepEqual(r.produced, ["a", "b"]);
  assert.deepEqual(r.consensusCalls, ["addr:10", "free", "malloc", "x"]);
  assert.deepEqual(r.uniqueCalls, { b: ["log_it"] });
  assert.equal(r.unavailable.c, "provider_unavailable");
  assert.equal(r.pairs.length, 1);
  assert.match(r.summary, /consensus calls/);
});

test("render: fallbacks and dropped optional args", () => {
  const ctx = { input: { function: "main", ghidra_address: "" } };
  assert.deepEqual(render({ a: "{{input.ghidra_address || input.address || input.function}}", b: "{{input.address}}" }, ctx), {
    a: "main",
  });
});

test("expandVars handles defaults, nesting and ~", () => {
  const env = { HOME: "/h", SET: "v", EMPTY: "" };
  assert.equal(expandVars("${SET}", env), "v");
  assert.equal(expandVars("${NOPE:-d}", env), "d");
  assert.equal(expandVars("${EMPTY:-d}", env), "d");
  assert.equal(expandVars("${NOPE:-${HOME}/zword/store}", env), "/h/zword/store");
  assert.equal(expandVars("~/x", env), "/h/x");
});

const config: GluttonyConfig = {
  engines: [
    { name: "one", kind: "mcp", command: tsx, args: [fixture], env: { FAKE_LABEL: "one", FAKE_CALLS: "malloc,free,printf" } },
    { name: "two", kind: "mcp", command: tsx, args: [fixture], env: { FAKE_LABEL: "two", FAKE_CALLS: "malloc,free,puts" } },
    { name: "ghidra", kind: "builtin", env: { GHIDRA_INSTALL_DIR: "/nonexistent" } },
  ],
  pipelines: [
    {
      name: "compare",
      lanes: {
        one: { steps: [{ id: "a", tool: "one__analyze", args: { binary: "{{input.binary}}" } }, { id: "d", tool: "one__decompile", args: { fn: "{{input.function}}" } }] },
        two: { steps: [{ id: "d", tool: "two__decompile", args: { fn: "{{input.address || input.function}}" } }] },
        ghidra: { extract: "items.0.c", steps: [{ id: "d", tool: "ghidra__decompile", args: { binary: "{{input.binary}}" } }] },
        broken: { steps: [{ id: "x", tool: "one__explode" }, { id: "d", tool: "one__decompile", args: { fn: "f" } }] },
      },
    },
  ],
};

const hub = new Hub(config, () => {});
before(() => hub.start());
after(() => hub.close());

test("compare pipeline runs lanes in parallel across engines and diffs them", async () => {
  const r = await hub.callTool("gluttony__run_pipeline", { name: "compare", input: { binary: "/bin/ls", function: "main" } });
  const report = flatten(r) as { status: string; compare: ReturnType<typeof compareLanes> };
  assert.equal(r.isError, false);
  assert.equal(report.status, "ok");
  assert.deepEqual(report.compare.produced.sort(), ["one", "two"]);
  assert.deepEqual(report.compare.consensusCalls, ["free", "malloc"]);
  assert.deepEqual(report.compare.uniqueCalls, { one: ["printf"], two: ["puts"] });
  assert.match(report.compare.unavailable.ghidra, /failed/);
  assert.equal(report.compare.unavailable.broken, "boom");
});
