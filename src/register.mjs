// Loaded with `node --import`. Teaches Node Deno's import rules and adds the Deno global.
import fs from "node:fs";
import * as nodeModule from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findConfig, mapSpecifier } from "./config.mjs";
import { ensureNpm, parseNpm } from "./npm.mjs";
import { cacheDir, downloadModule, resolveJsr, sha256 } from "./remote.mjs";

const config = findConfig(process.env.UNDENO_ENTRY_DIR ?? process.cwd(), JSON.parse(process.env.UNDENO_OPTIONS ?? "{}"));
const main = process.env.UNDENO_MAIN;
const isPackage = (url) => url?.includes("/node_modules/");
const isRemote = (url) => /^https?:/.test(url ?? "");

function resolve(specifier, context, next) {
  const { parentURL } = context;
  if (isPackage(parentURL)) return next(specifier, context);
  let target = isRemote(parentURL) ? specifier : mapSpecifier(specifier, config);
  if (isRemote(parentURL) && /^\.{0,2}\//.test(target)) target = new URL(target, parentURL).href;
  if (target.startsWith("jsr:")) target = resolveJsr(target, config.lock);
  if (target.startsWith("npm:")) {
    const { name, version, subpath } = parseNpm(target);
    // A package.json in the project is the project's own choice of version, so it goes first.
    if (!version || fs.existsSync(`${config.dir}/node_modules/${name}`)) {
      try {
        return next(name + subpath, { ...context, parentURL: pathToFileURL(config.dir + "/index.js").href });
      } catch (e) {
        if (e.code !== "ERR_MODULE_NOT_FOUND") throw e;
      }
    }
    return next(name + subpath, { ...context, parentURL: ensureNpm(target, config) });
  }
  if (isRemote(target)) {
    return { url: downloadModule(target, config.lock).url, shortCircuit: true, importAttributes: context.importAttributes };
  }
  return next(target, context);
}

function load(url, context, next) {
  const { pathname, protocol } = URL.canParse(url) ? new URL(url) : {};
  if (isPackage(url) || !(protocol === "file:" || isRemote(url))) return next(url, context);
  const remote = isRemote(url) ? downloadModule(url, config.lock) : null;
  if (context.importAttributes?.type === "json" || /\.json$/.test(pathname)) {
    return remote ? { format: "json", source: remote.source, shortCircuit: true } : next(url, context);
  }
  if (!remote && !/\.(m?[tj]s|[tj]sx)$/.test(pathname)) return next(url, context);
  const source = (remote?.source ?? fs.readFileSync(fileURLToPath(url))).toString("utf8");
  const extension = /\.m?([tj]sx?)$/.exec(pathname)?.[1] ?? (/typescript/.test(remote?.type) ? "ts" : "js");
  return { format: "module", source: withMain(toJavaScript(source, extension, url), url), shortCircuit: true };
}

// Node removes type annotations itself, quickly and without moving any line. The rest needs a real compiler:
// JSX, enums, namespaces, decorators, types imported like values, and "using" before Node 24.
const NEEDS_COMPILER = parseInt(process.versions.node) < 24
  ? /^\s*@[\w.]+|\busing\s+\w+\s*=/m
  : /^\s*@[\w.]+/m;

function toJavaScript(source, extension, url) {
  if (extension.length === 2 && !NEEDS_COMPILER.test(source)) {
    if (extension === "js") return source;
    try {
      const code = nodeModule.stripTypeScriptTypes(source);
      if (config.compilerOptions?.verbatimModuleSyntax || !hasUnusedImport(code)) return code;
    } catch (e) {
      if (e.code !== "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX") throw e;
    }
  }
  const { compilerOptions = {} } = config;
  const newJsx = compilerOptions.jsx === "precompile" || /@jsxImportSource\s/.test(source);
  const options = {
    loader: extension,
    target: `node${process.versions.node}`,
    sourcemap: "inline",
    sourcefile: url,
    tsconfigRaw: { compilerOptions: { ...compilerOptions, ...(newJsx && { jsx: "react-jsx" }) } },
  };
  const cached = path.join(cacheDir, "compiled", sha256(JSON.stringify([source, options])) + ".js");
  if (fs.existsSync(cached)) return fs.readFileSync(cached, "utf8");
  const { code } = nodeModule.createRequire(import.meta.url)("esbuild").transformSync(source, options);
  fs.mkdirSync(path.dirname(cached), { recursive: true });
  fs.writeFileSync(`${cached}.${process.pid}`, code);
  fs.renameSync(`${cached}.${process.pid}`, cached);
  return code;
}

// `import { SomeType } from "./types.ts"` without the word "type" is allowed in Deno, which leaves the import out.
// With the types gone, such a name appears nowhere else in the file. Being wrong here only costs a compilation.
const IMPORT = /^\s*import\s+([\w$]+)?\s*,?\s*(\{[^}]*\}|\*\s*as\s+[\w$]+)?\s*from\s*(["'])[^"']*\3/gm;
function hasUnusedImport(code) {
  const rest = code.replace(IMPORT, "").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
  const used = new Set(rest.match(/[\w$]+/g));
  for (const [, first = "", names = ""] of code.matchAll(IMPORT)) {
    const locals = names.replace(/[{}]/g, "").split(",").map((n) => n.trim().split(/\s+as\s+/).at(-1));
    if ([first, ...locals].some((name) => /^[\w$]+$/.test(name) && !used.has(name))) return true;
  }
  return false;
}

// Node 24 has import.meta.main for the main file only when Node itself starts it, so undeno always sets it.
// It goes on the first line to keep line numbers right.
function withMain(source, url) {
  const set = `import.meta.main=${url === main};`;
  const loaded = url === main ? '\n;globalThis[Symbol.for("undeno.loaded")]();' : "";
  return (source.startsWith("#!") ? source.replace(/\n|$/, `\n${set}`).replace(/^#!/, "//") : set + source) + loaded;
}

nodeModule.registerHooks({ resolve, load });
await import("./deno.mjs");
