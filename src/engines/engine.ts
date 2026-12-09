import type { EngineConfig, JsonSchema, ToolResult } from "../types.js";

export interface LocalTool {
  /** Un-prefixed tool name as the engine knows it. */
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

/** An engine is anything that can list tools and run them. */
export interface Engine {
  readonly config: EngineConfig;
  start(): Promise<void>;
  listTools(): LocalTool[];
  callTool(localName: string, args: Record<string, unknown>): Promise<ToolResult>;
  close(): Promise<void>;
}

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), ms);
    }),
  ]);
}
