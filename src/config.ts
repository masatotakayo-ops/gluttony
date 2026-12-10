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
  for (const p of raw.pipelines ?? []) {
    if (!p.steps?.length && !Object.keys(p.lanes ?? {}).length) {
      throw new Error(`${path}: pipeline "${p.name}" needs "steps" or "lanes"`);
    }
  }
  for (const e of raw.engines) {
    if (e.command) e.command = expandVars(e.command);
    if (e.args) e.args = e.args.map((a) => expandVars(a));
    if (e.cwd) e.cwd = expandVars(e.cwd);
    if (e.env) e.env = Object.fromEntries(Object.entries(e.env).map(([k, v]) => [k, expandVars(v)]));
  }
  return { exposeMode: "lazy", pipelines: [], ...raw };
}

/**
 * Expand ${VAR} and ${VAR:-default} from the environment. Defaults may nest
 * (${A:-${HOME}/x}); the innermost references expand first. "~/" at the start becomes $HOME/.
 */
export function expandVars(s: string, env: NodeJS.ProcessEnv = process.env): string {
  const re = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^${}]*))?\}/g;
  let prev: string;
  let out = s;
  do {
    prev = out;
    out = out.replace(re, (_, name: string, dflt?: string) => {
      const v = env[name];
      return v !== undefined && v !== "" ? v : (dflt ?? "");
    });
  } while (out !== prev);
  if (out === "~" || out.startsWith("~/")) out = (env.HOME ?? "") + out.slice(1);
  return out;
}

export const packageRoot = PACKAGE_ROOT;
