import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { EngineConfig, JsonSchema, ToolResult } from "../types.js";
import { type Engine, type LocalTool, withTimeout } from "./engine.js";

/** Spawns an external MCP server over stdio and proxies its tools. */
export class McpEngine implements Engine {
  private client?: Client;
  private tools: LocalTool[] = [];
  private stderrTail = "";

  constructor(readonly config: EngineConfig) {}

  async start(): Promise<void> {
    const transport = new StdioClientTransport({
      command: this.config.command!,
      args: this.config.args ?? [],
      env: { ...getDefaultEnvironment(), ...process.env, ...(this.config.env ?? {}) } as Record<string, string>,
      cwd: this.config.cwd,
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000);
    });
    const client = new Client({ name: "gluttony", version: "0.1.0" });
    // A first `npx -y pkg@latest` run downloads the package, which can take minutes.
    const timeout = this.config.startupTimeoutMs ?? (this.config.command === "npx" ? 300_000 : 60_000);
    try {
      await withTimeout(client.connect(transport), timeout, `${this.config.name}: connect`);
      this.tools = await withTimeout(this.listAll(client), timeout, `${this.config.name}: tools/list`);
      this.client = client;
    } catch (err) {
      await client.close().catch(() => {});
      const tail = this.stderrTail.trim();
      throw new Error(`${(err as Error).message}${tail ? `\n--- stderr ---\n${tail}` : ""}`);
    }
  }

  private async listAll(client: Client): Promise<LocalTool[]> {
    const out: LocalTool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : {});
      for (const t of page.tools) {
        out.push({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema as JsonSchema });
      }
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }

  listTools() {
    return this.tools;
  }

  async callTool(localName: string, args: Record<string, unknown>): Promise<ToolResult> {
    if (!this.client) throw new Error(`engine ${this.config.name} is not running`);
    return (await this.client.callTool({ name: localName, arguments: args }, undefined, {
      timeout: 30 * 60_000,
      resetTimeoutOnProgress: true,
    })) as ToolResult;
  }

  async close(): Promise<void> {
    await this.client?.close().catch(() => {});
    this.client = undefined;
  }
}
