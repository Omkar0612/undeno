// Reads deno.lock, versions 2 to 5, into one shape. undeno never writes it.
import fs from "node:fs";

/** { specifiers: {"jsr:@std/path": {"^1.0.0": "1.0.8"}}, jsr: {"@std/path@1.0.8": hash}, npm, remote, redirects } */
export function readLock(file, frozen = false) {
  const raw = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const packages = raw.packages ?? raw; // version 3 keeps the packages one level deeper
  const lock = { frozen, specifiers: {}, jsr: {}, npm: {}, remote: raw.remote ?? {}, redirects: raw.redirects ?? {} };
  const add = (specifier, version) => {
    const [, name, range] = /^((?:jsr:|npm:)@?[^@]+)@?(.*)$/.exec(specifier);
    // Version 3 writes "jsr:@std/path@1.0.8". "_react@18.3.1" at the end names a peer dependency.
    (lock.specifiers[name] ??= {})[range || "*"] = version.replace(/^(jsr|npm):@?[^@]+@/, "").split("_")[0];
  };
  for (const [key, value] of Object.entries(packages.specifiers ?? {})) add(/^(jsr|npm):/.test(key) ? key : `npm:${key}`, value);
  for (const [key, value] of Object.entries(raw.npm?.specifiers ?? {})) add(`npm:${key}`, `npm:${value}`); // version 2
  for (const [key, { integrity }] of Object.entries(packages.jsr ?? {})) lock.jsr[key] = integrity;
  for (const [key, value] of Object.entries(raw.npm?.packages ?? packages.npm ?? {})) {
    if (value.integrity) lock.npm[key.replace(/^(@?[^@]+@[^_]+)_.*$/, "$1")] = value.integrity;
  }
  return lock;
}

/** The first version a range allows and the first one it does not, so that "1", "1.x" and "^1.0.0" are the same. */
export function bounds(range) {
  if (["", "*", "latest"].includes(range)) return "any";
  const match = /^(\^|~|=)?v?(\d+)(?:\.(\d+|[x*]))?(?:\.(\d+|[x*])((?:-[\w.-]+)?))?$/.exec(range);
  if (!match) return range;
  const [, sign, major, b, c, pre = ""] = match;
  const [minor, patch] = [b, c].map((n) => /^\d+$/.test(n ?? "") ? Number(n) : undefined);
  const from = `${major}.${minor ?? 0}.${patch ?? 0}${pre}`;
  let to;
  if (minor === undefined) to = `${+major + 1}.0.0`;
  else if (sign === "^") {
    to = +major ? `${+major + 1}.0.0` : minor || patch === undefined ? `0.${minor + 1}.0` : `0.0.${patch + 1}`;
  } else if (sign === "~" || patch === undefined) to = `${major}.${minor + 1}.0`;
  else to = "exact";
  return `${from} ${to}`;
}

/** The version that deno.lock chose for this import, if any. Deno rewrites ranges, so they are compared by meaning. */
export function lockedVersion(lock, name, range) {
  const wanted = bounds(range || "*");
  const found = Object.entries(lock.specifiers[name] ?? {}).find(([key]) => bounds(key) === wanted)?.[1];
  if (!found) requireLocked(lock, `${name}@${range}`);
  return found;
}

export function requireLocked(lock, what) {
  if (lock.frozen) throw new Error(`${what} is not in deno.lock, and --frozen does not allow anything else`);
}
