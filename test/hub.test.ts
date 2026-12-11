import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { Hub } from "../src/hub.js";
import { render } from "../src/pipeline.js";
import { type GluttonyConfig, flatten } from "../src/types.js";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const fixture = join(here, "fixtures", "fake-engine.ts");
const tsx = join(root, "node_modules", ".bin", "tsx");

const config: GluttonyConfig = {
  exposeMode: "lazy",
  engines: [
    { name: "alpha", kind: "mcp", command: tsx, args: [fixture], env: { FAKE_LABEL: "alpha" }, capabilities: ["decompile"] },
    { name: "beta", kind: "mcp", command: tsx, args: [fixture], env: { FAKE_LABEL: "beta" } },
    { name: "broken", kind: "mcp", command: "definitely-not-a-real-binary-gluttony", startupTimeoutMs: 5000 },
    { name: "ghidra", kind: "builtin", env: { GHIDRA_INSTALL_DIR: "/nonexistent/ghidra" } },
    { name: "sleepy", kind: "mcp", command: tsx, args: [fixture], enabled: false },
  ],
  pipelines: [
    {
      name: "both",
      steps: [
        { id: "a", tool: "alpha__analyze", args: { binary: "{{input.binary}}" } },
        { id: "b", tool: "beta__decompile", args: { fn: "main_{{steps.a.arch}}" } },
      ],
    },
    {
      name: "tolerant",
      steps: [
        { id: "x", tool: "alpha__explode", optional: true },
        { id: "y", tool: "beta__analyze", args: { binary: "/bin/true" } },
      ],
    },
    {
      name: "strict",
      steps: [
        { id: "x", tool: "alpha__explode" },
        { id: "y", tool: "beta__analyze", args: { binary: "/bin/true" } },
      ],
    },
  ],
};

describe("hub", () => {
  const hub = new Hub(config, () => {});
  before(() => hub.start());
  after(() => hub.close());

  test("engines start independently; failures are isolated and explained", () => {
    const st = Object.fromEntries(hub.engineStatus().map((s) => [s.name, s]));
    assert.equal(st.alpha.state, "ready");
    assert.equal(st.alpha.toolCount, 3);
    assert.equal(st.beta.state, "ready");
    assert.equal(st.broken.state, "failed");
    assert.equal(st.ghidra.state, "failed");
    assert.match(st.ghidra.error!, /analyzeHeadless not found/);
    assert.equal(st.sleepy.state, "disabled");
  });

  test("tools are namespaced per engine", () => {
    const names = hub.engineTools().map((t) => t.name).sort();
    assert.deepEqual(names, [
      "alpha__analyze", "alpha__decompile", "alpha__explode",
      "beta__analyze", "beta__decompile", "beta__explode",
    ]);
  });

  test("lazy mode exposes only meta-tools", () => {
    assert.ok(hub.exposedTools().every((t) => t.name.startsWith("gluttony__")));
  });

  test("direct and proxied calls reach the right engine", async () => {
    const r = await hub.callTool("beta__analyze", { binary: "/bin/ls" });
    assert.deepEqual(flatten(r), { engine: "beta", binary: "/bin/ls", arch: "x86-64", functions: 3 });
    const viaMeta = await hub.callTool("gluttony__call", { tool: "alpha__decompile", arguments: { fn: "f" } });
    assert.equal(flatten(viaMeta), "int f(void) { return 0; } // alpha");
  });

  test("calls to failed or unknown engines return errors, not throws", async () => {
    const r = await hub.callTool("broken__x", {});
    assert.equal(r.isError, true);
    assert.match(String(flatten(r)), /failed/);
    assert.equal((await hub.callTool("nope__x", {})).isError, true);
    assert.equal((await hub.callTool("noseparator", {})).isError, true);
  });

  test("search_tools filters by keywords and engine", async () => {
    const r = flatten(await hub.callTool("gluttony__search_tools", { query: "decompile", engine: "beta" })) as {
      total: number;
      tools: { name: string }[];
    };
    assert.equal(r.total, 1);
    assert.equal(r.tools[0].name, "beta__decompile");
  });

  test("fanout runs calls side by side", async () => {
    const r = flatten(
      await hub.callTool("gluttony__fanout", {
        calls: [
          { tool: "alpha__decompile", arguments: { fn: "main" } },
          { tool: "beta__decompile", arguments: { fn: "main" } },
          { tool: "alpha__explode" },
        ],
      }),
    ) as { tool: string; isError: boolean; output: unknown }[];
    assert.equal(r.length, 3);
    assert.match(String(r[0].output), /alpha/);
    assert.match(String(r[1].output), /beta/);
    assert.equal(r[2].isError, true);
  });

  test("pipelines thread outputs between engines", async () => {
    const r = flatten(await hub.callTool("gluttony__run_pipeline", { name: "both", input: { binary: "/bin/ls" } })) as {
      status: string;
      steps: { output: unknown }[];
    };
    assert.equal(r.status, "ok");
    assert.equal(r.steps[1].output, "int main_x86-64(void) { return 0; } // beta");
  });

  test("optional steps tolerate failure; required ones abort", async () => {
    const t = flatten(await hub.callTool("gluttony__run_pipeline", { name: "tolerant" })) as { status: string };
    assert.equal(t.status, "partial");
    const s = flatten(await hub.callTool("gluttony__run_pipeline", { name: "strict" })) as {
      status: string;
      steps: { status: string }[];
    };
    assert.equal(s.status, "failed");
    assert.equal(s.steps[1].status, "skipped");
  });
});

test("render keeps raw values for whole-string templates", () => {
  const ctx = { input: { n: 5, s: "x" }, steps: { a: { list: [1, 2] } } };
  assert.equal(render("{{input.n}}", ctx), 5);
  assert.deepEqual(render({ l: "{{steps.a.list}}" }, ctx), { l: [1, 2] });
  assert.equal(render("n={{input.n}} s={{input.s}} miss={{input.zz}}", ctx), "n=5 s=x miss=");
});

test("gluttony serve works as one MCP server end to end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gluttony-test-"));
  const cfgPath = join(dir, "gluttony.config.json");
  writeFileSync(cfgPath, JSON.stringify({ ...config, exposeMode: "all", engines: config.engines.slice(0, 2) }));
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({ command: tsx, args: [join(root, "src", "cli.ts"), "serve", "--config", cfgPath], stderr: "ignore" }),
  );
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("gluttony__engines"));
    assert.ok(names.includes("alpha__analyze"));
    assert.ok(names.includes("beta__decompile"));
    const r = (await client.callTool({ name: "alpha__analyze", arguments: { binary: "/x" } })) as {
      content: { text: string }[];
    };
    assert.equal(JSON.parse(r.content[0].text).engine, "alpha");
  } finally {
    await client.close();
  }
});

test("serve answers the handshake at once while a slow engine is still starting", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gluttony-slow-"));
  const cfgPath = join(dir, "gluttony.config.json");
  writeFileSync(
    cfgPath,
    JSON.stringify({
      exposeMode: "lazy",
      engines: [{ name: "slow", kind: "mcp", command: tsx, args: [fixture], env: { FAKE_LABEL: "slow", FAKE_DELAY_MS: "6000" } }],
    }),
  );
  const client = new Client({ name: "test", version: "0" });
  const t0 = Date.now();
  await client.connect(
    new StdioClientTransport({ command: tsx, args: [join(root, "src", "cli.ts"), "serve", "--config", cfgPath], stderr: "ignore" }),
  );
  try {
    const { tools } = await client.listTools();
    assert.ok(Date.now() - t0 < 5000, `handshake took ${Date.now() - t0} ms`);
    assert.ok(tools.some((t) => t.name === "gluttony__engines"));
    // A call waits for the engine instead of failing.
    const r = (await client.callTool({ name: "slow__analyze", arguments: { binary: "/x" } })) as { content: { text: string }[] };
    assert.equal(JSON.parse(r.content[0].text).engine, "slow");
  } finally {
    await client.close();
  }
});
