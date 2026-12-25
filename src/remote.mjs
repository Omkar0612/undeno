// Downloads https: and jsr: modules into a cache, and checks them against deno.lock.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const cacheDir = process.env.UNDENO_DIR ??
  path.join(process.env.XDG_CACHE_HOME ?? process.env.LOCALAPPDATA ?? path.join(os.homedir(), ".cache"), "undeno");
const JSR = process.env.JSR_URL ?? "https://jsr.io/";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

// Module resolution is synchronous and fetch is not, so a short-lived process does the download.
// ponytail: one process per file on the first run only. Crawl the graph in parallel if big projects start slowly.
const DOWNLOAD = `
const res = await fetch(process.argv[1], { headers: { accept: "*/*", "user-agent": "undeno" } });
if (!res.ok) { process.stderr.write(res.status + " " + res.statusText); process.exit(1); }
const body = Buffer.from(await res.arrayBuffer()).toString("base64");
process.stdout.write(JSON.stringify({ url: res.url, type: res.headers.get("content-type") ?? "", body }));`;

/** Returns { url, type, source } where url is the address after redirects. */
export function download(url, { fresh = false } = {}) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error(`undeno only imports over https: ${url}`);
  }
  const file = path.join(cacheDir, "remote", sha256(url) + ".json");
  if (fresh || !fs.existsSync(file)) {
    let answer;
    try {
      const env = { ...process.env };
      delete env.NODE_OPTIONS;
      answer = execFileSync(process.execPath, ["--input-type=module", "-e", DOWNLOAD, url], {
        env,
        maxBuffer: 1 << 28,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      const reason = String(e.stderr ?? e.message).trim().split("\n").find((l) => /\w/.test(l)) ?? "";
      throw new Error(`Could not download ${url}: ${reason}`);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const partial = `${file}.${process.pid}`;
    fs.writeFileSync(partial, answer);
    fs.renameSync(partial, file);
  }
  const { url: finalUrl, type, body } = JSON.parse(fs.readFileSync(file, "utf8"));
  return { url: finalUrl, type, source: Buffer.from(body, "base64") };
}

export function downloadModule(url, lock) {
  const result = download(url);
  const expected = lock.remote?.[result.url] ?? lock.remote?.[url];
  if (expected && expected !== sha256(result.source)) throw new Error(`${url} does not match deno.lock`);
  const manifest = jsrManifestFor(result.url, lock);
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
    const expected = lock.jsr?.[id]?.integrity;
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
  let version = lock.specifiers?.[`jsr:${name}@${range}`]?.split("_")[0];
  if (!version) {
    const pick = (fresh) => {
      const { versions } = JSON.parse(download(`${JSR}${name}/meta.json`, { fresh }).source);
      return pickVersion(range, Object.keys(versions).filter((v) => !versions[v].yanked));
    };
    version = pick(false) ?? pick(true);
    if (!version) throw new Error(`JSR has no version of ${name} that fits "${range}"`);
  }
  const target = jsrManifest(name, version, lock).exports[subpath ? "." + subpath : "."];
  if (!target) throw new Error(`jsr:${name}@${version} has no export "${subpath || "."}"`);
  return new URL(target, `${JSR}${name}/${version}/`).href;
}
