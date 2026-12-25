// Finds and reads deno.json, deno.jsonc and deno.lock.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** JSON with comments and trailing commas. */
export function parseJsonc(text) {
  const plain = text.replace(/^\uFEFF/, "").replace(
    /("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_, string) => string ?? " ",
  );
  return JSON.parse(plain.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, string) => string ?? ""));
}

export function findConfig(from, explicit) {
  if (explicit) return read(path.resolve(explicit));
  for (let dir = path.resolve(from);; dir = path.dirname(dir)) {
    for (const name of ["deno.json", "deno.jsonc"]) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) return read(file);
    }
    if (dir === path.dirname(dir)) return { dir: path.resolve(from), file: null, imports: {}, tasks: {}, lock: {} };
  }
}

function read(file) {
  const dir = path.dirname(file);
  const config = parseJsonc(fs.readFileSync(file, "utf8"));
  let imports = config.imports ?? {};
  let importsBase = file;
  if (config.importMap && !config.imports) {
    importsBase = path.resolve(dir, config.importMap);
    imports = parseJsonc(fs.readFileSync(importsBase, "utf8")).imports ?? {};
  }
  const lockFile = path.join(dir, "deno.lock");
  const lock = fs.existsSync(lockFile) ? JSON.parse(fs.readFileSync(lockFile, "utf8")) : {};
  return { dir, file, imports, importsBase: pathToFileURL(importsBase).href, tasks: config.tasks ?? {}, compilerOptions: config.compilerOptions, lock };
}

/** Applies the import map the way Deno does, including `@std/path/posix` for a `jsr:` or `npm:` entry. */
export function mapSpecifier(specifier, { imports, importsBase }) {
  let best = null;
  for (const [key, target] of Object.entries(imports ?? {})) {
    if (typeof target !== "string") continue;
    if (key === specifier) return absolute(target, importsBase);
    const prefix = key.endsWith("/") ? key : /^(jsr|npm):/.test(target) ? key + "/" : null;
    if (prefix && specifier.startsWith(prefix) && prefix.length > (best?.prefix.length ?? 0)) {
      best = { prefix, target: key.endsWith("/") ? target : target.replace(/\/?$/, "/") };
    }
  }
  return best ? absolute(best.target + specifier.slice(best.prefix.length), importsBase) : specifier;
}

const absolute = (target, base) => /^\.{0,2}\//.test(target) ? new URL(target, base).href : target;
