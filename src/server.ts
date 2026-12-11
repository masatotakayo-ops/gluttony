import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Hub } from "./hub.js";

/**
 * Expose the hub as a single MCP server over stdio. The connection is accepted at once and the
 * engines start in the background (`starting`), so a slow engine (say, a first `npx` download)
 * never makes the client's startup time out. Tool calls wait for the engines to be ready.
 */
export async function serve(hub: Hub, starting: Promise<void> = Promise.resolve()): Promise<void> {
  const server = new Server(
    { name: "gluttony", version: "0.1.0" },
    {
      capabilities: { tools: { listChanged: true } },
      instructions:
        "Gluttony federates reverse-engineering, rebuild and Rust-porting engines (Borer, Zword, REA, Ghidra, Craft Anything, Rust Anything). " +
        "Start with gluttony__engines, find tools with gluttony__search_tools, inspect with gluttony__describe_tool, " +
        "then run them with gluttony__call, gluttony__fanout or gluttony__run_pipeline.",
    },
  );

  // Lazy mode lists only meta-tools, which never depend on engines; "all" mode waits for them.
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    if (hub.config.exposeMode === "all") await starting;
    return listTools();
  });
  const listTools = () => ({
    tools: hub.exposedTools().map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: { type: "object", ...t.inputSchema } as { type: "object"; [k: string]: unknown },
    })),
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    await starting;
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
  // Tool descriptions (e.g. the pipeline list) and "all" mode's catalog change once engines are up.
  void starting.then(() => server.sendToolListChanged().catch(() => {}));
}
