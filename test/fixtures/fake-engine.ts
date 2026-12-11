// A tiny stand-in engine: an MCP server over stdio exposing a few tools.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const label = process.env.FAKE_LABEL ?? "fake";
const server = new McpServer({ name: label, version: "0.0.0" });

server.registerTool(
  "analyze",
  { description: `Analyze a binary (${label})`, inputSchema: { binary: z.string() } },
  async ({ binary }) => ({
    content: [{ type: "text", text: JSON.stringify({ engine: label, binary, arch: "x86-64", functions: 3 }) }],
  }),
);

server.registerTool(
  "decompile",
  { description: `Decompile a function (${label})`, inputSchema: { fn: z.string() } },
  async ({ fn }) => {
    const calls = (process.env.FAKE_CALLS ?? "").split(",").filter(Boolean);
    const body = calls.map((c) => `  ${c}("hello");`).join("\n");
    const text = calls.length ? `int ${fn}(void) {\n${body}\n  return 0;\n}` : `int ${fn}(void) { return 0; } // ${label}`;
    return { content: [{ type: "text", text }] };
  },
);

server.registerTool("explode", { description: "Always fails" }, async () => ({
  content: [{ type: "text", text: "boom" }],
  isError: true,
}));

const delay = Number(process.env.FAKE_DELAY_MS ?? 0);
if (delay) await new Promise((r) => setTimeout(r, delay));
await server.connect(new StdioServerTransport());
