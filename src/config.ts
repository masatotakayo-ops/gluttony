import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { GluttonyConfig } from "./types.js";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Resolution order: explicit path, $GLUTTONY_CONFIG, ./gluttony.config.json, the bundled default. */
export function resolveConfigPath(explicit?: string): string {
  const candidates = [
    explicit,
    process.env.GLUTTONY_CONFIG,
    resolve(process.cwd(), "gluttony.config.json"),
    resolve(PACKAGE_ROOT, "gluttony.config.json"),
  ].filter((p): p is string => Boolean(p));
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(`No gluttony config found. Tried: ${candidates.join(", ")}`);
  return found;
}

export function loadConfig(explicit?: string): GluttonyConfig {
  const path = resolveConfigPath(explicit);
  const raw = JSON.parse(readFileSync(path, "utf8")) as GluttonyConfig;
  if (!Array.isArray(raw.engines)) throw new Error(`${path}: "engines" must be an array`);
  const names = new Set<string>();
  for (const e of raw.engines) {
    if (!/^[a-z][a-z0-9-]*$/.test(e.name)) throw new Error(`${path}: invalid engine name "${e.name}"`);
    if (names.has(e.name)) throw new Error(`${path}: duplicate engine "${e.name}"`);
    if (e.name === "gluttony") throw new Error(`${path}: "gluttony" is reserved`);
    if (e.kind === "mcp" && !e.command) throw new Error(`${path}: mcp engine "${e.name}" needs a command`);
    names.add(e.name);
  }
  return { exposeMode: "lazy", pipelines: [], ...raw };
}

export const packageRoot = PACKAGE_ROOT;
