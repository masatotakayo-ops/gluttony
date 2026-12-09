import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Hub } from "./hub.js";

/** Expose the hub as a single MCP server over stdio. */
export async function serve(hub: Hub): Promise<void> {
  const server = new Server(
    { name: "gluttony", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Gluttony federates reverse-engineering and rebuild engines (Borer, REA, Ghidra, Craft Anything). " +
        "Start with gluttony__engines, find tools with gluttony__search_tools, inspect with gluttony__describe_tool, " +
        "then run them with gluttony__call, gluttony__fanout or gluttony__run_pipeline.",
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: hub.exposedTools().map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: { type: "object", ...t.inputSchema } as { type: "object"; [k: string]: unknown },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const res = await hub.callTool(req.params.name, (req.params.arguments as Record<string, unknown>) ?? {});
    return res as never;
  });

  const shutdown = async () => {
    await hub.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await server.connect(new StdioServerTransport());
  server.onclose = () => void shutdown();
}
