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
  async ({ fn }) => ({ content: [{ type: "text", text: `int ${fn}(void) { return 0; } // ${label}` }] }),
);

server.registerTool("explode", { description: "Always fails" }, async () => ({
  content: [{ type: "text", text: "boom" }],
  isError: true,
}));

await server.connect(new StdioServerTransport());
