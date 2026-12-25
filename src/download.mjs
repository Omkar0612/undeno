// Run as a separate process by remote.mjs, because module resolution cannot wait for a download itself.
// Saves one file and, to save starting a process for each of them, also the files it imports.
//   node download.mjs <url> <cache folder>
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const [, , first, folder] = process.argv;
const fileFor = (url) => path.join(folder, createHash("sha256").update(url).digest("hex") + ".json");
const seen = new Set();
const IMPORT = /\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+|https:\/\/deno\.land\/[^"']+)["']/g;

async function save(url) {
  const res = await fetch(url, { headers: { accept: "*/*", "user-agent": "undeno" } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const body = Buffer.from(await res.arrayBuffer());
  const type = res.headers.get("content-type") ?? "";
  const file = fileFor(url);
  const answer = JSON.stringify({ url: res.url, type, body: body.toString("base64") });
  await fs.writeFile(`${file}.${process.pid}`, answer);
  await fs.rename(`${file}.${process.pid}`, file);
  return { url: res.url, text: /json|image|wasm/.test(type) ? "" : body.toString("utf8") };
}

async function crawl(url) {
  seen.add(url);
  const { url: from, text } = await save(url);
  const next = [...text.matchAll(IMPORT)].map((m) => new URL(m[1], from).href).filter((u) => !seen.has(u));
  await Promise.all([...new Set(next)].map(async (u) => {
    seen.add(u);
    // Whatever goes wrong here is ignored: if the file is really needed, it is asked for again on its own.
    if (!await fs.access(fileFor(u)).then(() => true, () => false)) await crawl(u).catch(() => {});
  }));
}

try {
  await fs.mkdir(folder, { recursive: true });
  await crawl(first);
} catch (e) {
  console.error(e.cause?.message ?? e.message);
  process.exit(1);
}
