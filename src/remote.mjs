// Downloads https: and jsr: modules into a cache, and checks them against deno.lock.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { lockedVersion, requireLocked } from "./lock.mjs";

export const cacheDir = process.env.UNDENO_DIR ??
  path.join(process.env.XDG_CACHE_HOME ?? process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".cache"), "undeno");
const JSR = process.env.JSR_URL ?? "https://jsr.io/";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

const downloader = fileURLToPath(new URL("./download.mjs", import.meta.url));

/** Returns { url, type, source } where url is the address after redirects. */
export function download(url, { fresh = false } = {}) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error(`undeno only imports over https: ${url}`);
  }
  const folder = path.join(cacheDir, "remote");
  const file = path.join(folder, sha256(url) + ".json");
  if (fresh || !fs.existsSync(file)) {
    const { status, stderr } = spawnSync(process.execPath, [downloader, url, folder], {
      env: { ...process.env, NODE_OPTIONS: "" },
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
    });
    if (status !== 0) throw new Error(`Could not download ${url}: ${stderr.trim()}`);
  }
  const { url: finalUrl, type, body } = JSON.parse(fs.readFileSync(file, "utf8"));
  return { url: finalUrl, type, source: Buffer.from(body, "base64") };
}

export function downloadModule(url, lock) {
  const result = download(lock.redirects[url] ?? url);
  const expected = lock.remote[result.url] ?? lock.remote[url];
  if (expected && expected !== sha256(result.source)) throw new Error(`${url} does not match deno.lock`);
  const manifest = jsrManifestFor(result.url, lock);
  if (!expected && !manifest) requireLocked(lock, url);
  if (manifest && manifest.checksum !== `sha256-${sha256(result.source)}`) {
    throw new Error(`${url} does not match the checksum JSR published`);
  }
  return result;
}

const versionParts = (v) => v.split("+")[0].split("-")[0].split(".").map(Number);
function compare(a, b) {
  const [x, y] = [versionParts(a), versionParts(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || (b.includes("-") ? 1 : 0) - (a.includes("-") ? 1 : 0) ||
    a.localeCompare(b, "en", { numeric: true });
}

/** Picks the newest version in a range such as "1", "^1.2.0", "~1.2", "1.2.3" or "*". */
export function pickVersion(range, versions) {
  if (versions.includes(range)) return range;
  const match = /^(\^|~)?(\d+)(?:\.(\d+))?(?:\.(\d+)(-[\w.]+)?)?$/.exec(range);
  if (!match && !["", "*", "latest"].includes(range)) throw new Error(`undeno cannot read the version range "${range}"`);
  const fits = (v) => {
    if (!match) return !v.includes("-");
    const [, sign, major, minor, patch, pre] = match;
    if (v.includes("-") && !pre) return false;
    const [a, b, c] = versionParts(v);
    if (a !== +major || compare(v, `${major}.${minor ?? 0}.${patch ?? 0}${pre ?? ""}`) < 0) return false;
    if (minor === undefined) return true;
    if (patch !== undefined && !sign) return false; // an exact version that does not exist
    if (sign === "^") return +major > 0 || (b === +minor && (+minor > 0 || patch === undefined || c === +patch));
    return b === +minor;
  };
  return versions.filter(fits).sort(compare).at(-1);
}

const manifests = new Map();
function jsrManifest(name, version, lock) {
  const id = `${name}@${version}`;
  if (!manifests.has(id)) {
    const { source } = download(`${JSR}${name}/${version}_meta.json`);
    const expected = lock.jsr[id];
    if (!expected) requireLocked(lock, `jsr:${id}`);
    if (expected && expected !== sha256(source)) throw new Error(`jsr:${id} does not match deno.lock`);
    manifests.set(id, JSON.parse(source));
  }
  return manifests.get(id);
}

function jsrManifestFor(url, lock) {
  if (!url.startsWith(JSR)) return null;
  const match = /^(@[^/]+\/[^/]+)\/([^/]+)(\/.+)$/.exec(url.slice(JSR.length));
  return match && jsrManifest(match[1], match[2], lock).manifest[decodeURI(match[3])];
}

/** jsr:@std/path@1/posix -> https://jsr.io/@std/path/1.0.8/posix/mod.ts */
export function resolveJsr(specifier, lock) {
  const match = /^jsr:\/?(@[^/]+\/[^/@]+)(?:@([^/]*))?(\/.*)?$/.exec(specifier);
  if (!match) throw new Error(`undeno cannot read "${specifier}"`);
  const [, name, range = "*", subpath = ""] = match;
  let version = lockedVersion(lock, `jsr:${name}`, range);
  if (!version) {
    const pick = (fresh) => {
      const { versions } = JSON.parse(download(`${JSR}${name}/meta.json`, { fresh }).source);
      return pickVersion(range, Object.keys(versions).filter((v) => !versions[v].yanked));
    };
    version = pick(false) ?? pick(true);
    if (!version) throw new Error(`JSR has no version of ${name} that fits "${range}"`);
  }
  const target = jsrManifest(name, version, lock).exports[subpath.length > 1 ? "." + subpath : "."];
  if (!target) throw new Error(`jsr:${name}@${version} has no export "${subpath || "."}"`);
  return new URL(target, `${JSR}${name}/${version}/`).href;
}
