// Finds and reads deno.json, deno.jsonc and deno.lock.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readLock } from "./lock.mjs";

/** JSON with comments and trailing commas. */
export function parseJsonc(text) {
  const plain = text.replace(/^\uFEFF/, "").replace(
    /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_, string) => string ?? " ",
  );
  return JSON.parse(plain.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, string) => string ?? ""));
}

const NAMES = ["deno.json", "deno.jsonc"];
const configIn = (dir) => NAMES.map((name) => path.join(dir, name)).find((file) => fs.existsSync(file));

/** options: { config, lock, noLock, frozen }, from the command line. */
export function findConfig(from, { config: explicit, lock: lockFile, noLock, frozen } = {}) {
  let file = explicit && path.resolve(explicit);
  for (let dir = path.resolve(from); !file; dir = path.dirname(dir)) {
    file = configIn(dir);
    if (dir === path.dirname(dir)) break;
  }
  const own = file ? read(file) : { dir: path.resolve(from), imports: {}, tasks: {} };
  const root = file && !own.workspace ? workspaceRoot(own.dir) : null;
  // "lock" can be false, a path, or { path, frozen }.
  const setting = (root ?? own).lock;
  const { path: lockPath = "deno.lock", frozen: alwaysFrozen } = typeof setting === "string" ? { path: setting } : setting || {};
  const lock = lockFile ? path.resolve(lockFile) : path.resolve((root ?? own).dir, lockPath);
  return {
    ...own,
    imports: { ...root?.imports, ...own.imports },
    compilerOptions: { ...root?.compilerOptions, ...own.compilerOptions },
    tasks: { ...root?.tasks, ...own.tasks },
    taskDir: (name) => name in own.tasks || !root ? own.dir : root.dir,
    lock: readLock(noLock || (setting === false && !lockFile) ? null : lock, frozen ?? alwaysFrozen),
  };
}

/** The folder above that lists this one in "workspace". Its import map and lock file count here too. */
function workspaceRoot(member) {
  for (let dir = path.dirname(member); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const file = configIn(dir);
    const root = file && read(file);
    if (root?.workspace) return root;
  }
  return null;
}

function read(file) {
  const config = parseJsonc(fs.readFileSync(file, "utf8"));
  const dir = path.dirname(file);
  const mapFile = config.importMap && !config.imports ? path.resolve(dir, config.importMap) : file;
  const map = mapFile === file ? config : parseJsonc(fs.readFileSync(mapFile, "utf8"));
  const base = pathToFileURL(mapFile).href;
  const imports = Object.fromEntries(Object.entries(map.imports ?? {}).map(([key, target]) => [key, absolute(target, base)]));
  return { ...config, dir, imports, tasks: config.tasks ?? {} };
}

/** Applies the import map the way Deno does, including `@std/path/posix` for a `jsr:` or `npm:` entry. */
export function mapSpecifier(specifier, { imports }) {
  let best = null;
  for (const [key, target] of Object.entries(imports ?? {})) {
    if (typeof target !== "string") continue;
    if (key === specifier) return target;
    const prefix = key.endsWith("/") ? key : /^(jsr|npm):/.test(target) ? key + "/" : null;
    if (prefix && specifier.startsWith(prefix) && prefix.length > (best?.prefix.length ?? 0)) {
      best = { prefix, target: key.endsWith("/") ? target : target.replace(/\/?$/, "/") };
    }
  }
  return best ? best.target + specifier.slice(best.prefix.length) : specifier;
}

const absolute = (target, base) => typeof target === "string" && /^\.{0,2}\//.test(target) ? new URL(target, base).href : target;
