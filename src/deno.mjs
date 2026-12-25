// Builds the Deno global.
import * as dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import { isatty } from "node:tty";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import "./events.mjs";
import { cron } from "./cron.mjs";
import { errors, NotInUndeno, translate } from "./errors.mjs";
import { fileApi, FsFile, SeekMode } from "./fs.mjs";
import { AtomicOperation, Kv, KvListIterator, KvU64, openKv } from "./kv.mjs";
import { ChildProcess, Command } from "./process.mjs";
import { denoShim } from "./shim.mjs";
import { serve } from "./serve.mjs";
import { test } from "./test.mjs";

const env = {
  get: (name) => process.env[name],
  set: (name, value) => void (process.env[name] = value),
  has: (name) => name in process.env,
  delete: (name) => void delete process.env[name],
  toObject: () => ({ ...process.env }),
};

const stdin = {
  read: (buffer) => new Promise((done, fail) =>
    fs.read(0, buffer, 0, buffer.byteLength, null, (e, n) =>
      e && e.code !== "EOF" ? fail(translate(e)) : done(n || null))),
  readSync(buffer) {
    try {
      return fs.readSync(0, buffer, 0, buffer.byteLength, null) || null;
    } catch (e) {
      if (e.code === "EOF") return null;
      throw translate(e);
    }
  },
  get readable() {
    return this.stream ??= Readable.toWeb(process.stdin);
  },
  isTerminal: () => isatty(0),
  setRaw: (on) => void process.stdin.setRawMode?.(on),
  close: () => process.stdin.destroy(),
};
Object.defineProperty(stdin, "stream", { writable: true, enumerable: false, value: undefined });

const output = (stream, fd) => {
  let web;
  return {
    write: (data) => new Promise((done, fail) => stream.write(data, (e) => e ? fail(translate(e)) : done(data.byteLength))),
    writeSync: (data) => fs.writeSync(fd, data),
    get writable() {
      // Closing Deno.stdout.writable must not close the process's own output.
      return web ??= new WritableStream({ write: (data) => new Promise((next) => stream.write(data, () => next())) });
    },
    isTerminal: () => isatty(fd),
    close: () => {},
  };
};

const granted = () => ({ state: "granted", onchange: null, partial: false });
const permissions = {
  query: async () => granted(),
  request: async () => granted(),
  revoke: async () => granted(),
  querySync: granted,
  requestSync: granted,
  revokeSync: granted,
};

const resolveDns = async (name, type, { nameServer } = {}) => {
  const resolver = new dns.Resolver();
  if (nameServer) resolver.setServers([`${nameServer.ipAddr}:${nameServer.port ?? 53}`]);
  const records = await resolver.resolve(name, type).catch((e) => {
    throw ["ENOTFOUND", "ENODATA"].includes(e.code) ? new errors.NotFound(e.message) : e;
  });
  return type === "MX" ? records.map(({ priority, exchange }) => ({ preference: priority, exchange })) : records;
};

const processInfo = {
  consoleSize() {
    const { columns, rows } = [process.stdout, process.stderr].find((s) => s.isTTY) ?? {};
    if (!columns) throw new Error("Inappropriate ioctl for device (os error 25)");
    return { columns, rows };
  },
  systemMemoryInfo: () => ({ total: os.totalmem(), free: os.freemem(), available: process.availableMemory() }),
  networkInterfaces: () =>
    Object.entries(os.networkInterfaces()).flatMap(([name, all]) => all.map(({ family, address, netmask, scopeid, cidr, mac }) => (
      { name, family, address, netmask, scopeid: scopeid ?? null, cidr, mac }
    ))),
};

const main = process.env.UNDENO_MAIN;
const Deno = {
  args: process.argv.slice(2),
  build: {
    target: `${{ x64: "x86_64", arm64: "aarch64" }[process.arch]}-${
      { linux: "unknown-linux-gnu", darwin: "apple-darwin", win32: "pc-windows-msvc" }[process.platform]
    }`,
    arch: { x64: "x86_64", arm64: "aarch64" }[process.arch] ?? process.arch,
    os: process.platform === "win32" ? "windows" : process.platform,
    vendor: { darwin: "apple", win32: "pc" }[process.platform] ?? "unknown",
    env: { linux: "gnu", win32: "msvc" }[process.platform],
    standalone: false,
  },
  // The Deno release whose behaviour undeno is compared with.
  version: { deno: "2.9.10", v8: process.versions.v8, typescript: "6.0.3" },
  mainModule: main,
  noColor: !!process.env.NO_COLOR,
  pid: process.pid,
  ppid: process.ppid,
  get exitCode() {
    return process.exitCode ?? 0;
  },
  set exitCode(code) {
    process.exitCode = code;
  },
  errors,
  env,
  permissions,
  stdin,
  stdout: output(process.stdout, 1),
  stderr: output(process.stderr, 2),
  ...fileApi,
  ...processInfo,
  FsFile,
  SeekMode,
  Command,
  ChildProcess,
  Kv,
  KvU64,
  KvListIterator,
  AtomicOperation,
  openKv,
  cron,
  serve,
  test,
  cwd: () => process.cwd(),
  chdir(dir) {
    const target = dir instanceof URL ? fileURLToPath(dir) : dir;
    try {
      process.chdir(target);
    } catch (e) {
      throw translate(e, "chdir", target);
    }
  },
  exit: (code) => process.exit(code ?? process.exitCode ?? 0),
  execPath: () => denoShim(),
  hostname: os.hostname,
  osRelease: os.release,
  osUptime: () => Math.floor(os.uptime()),
  loadavg: os.loadavg,
  memoryUsage: () => {
    const { rss, heapTotal, heapUsed, external } = process.memoryUsage();
    return { rss, heapTotal, heapUsed, external };
  },
  uid: () => process.getuid?.() ?? null,
  gid: () => process.getgid?.() ?? null,
  umask: (mask) => process.umask(mask),
  kill: (pid, signal = "SIGTERM") => {
    try {
      process.kill(pid, signal);
    } catch (e) {
      throw e.code === "ESRCH" ? new errors.NotFound("No such process (os error 3)") : translate(e);
    }
  },
  addSignalListener: (signal, handler) => void process.on(signal, handler),
  removeSignalListener: (signal, handler) => void process.off(signal, handler),
  inspect: (value, options = {}) => inspect(value, { depth: 4, breakLength: 80, ...options, ...(options.colors === undefined && { colors: false }) }),
  resolveDns,
  isatty,
  refTimer: () => {},
  unrefTimer: () => {},
};

// These exist, so that `if (Deno.listen)` works, but say clearly that they are missing when called.
for (const name of [
  "bench", "connect", "connectTls", "createHttpClient", "dlopen", "listen", "listenDatagram", "listenTls", "startTls",
  "upgradeWebSocket",
]) Deno[name] = () => { throw new NotInUndeno(`Deno.${name}`); };

globalThis.Deno = Deno;
globalThis.self ??= globalThis;

// Deno can fetch files of this computer, Node cannot.
const nodeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const address = input instanceof Request ? input.url : String(input);
  if (!address.startsWith("file:")) return nodeFetch(input, init);
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (method.toUpperCase() !== "GET") throw new TypeError(`Fetching files only supports the GET method: received ${method}`);
  try {
    const response = new Response((await Deno.open(new URL(address))).readable);
    return Object.defineProperty(response, "url", { value: address });
  } catch (e) {
    throw new TypeError("NetworkError when attempting to fetch resource", { cause: e });
  }
};

// Browser-style dialogs, which Deno offers in the terminal.
const ask = (question) => {
  if (!isatty(0)) return null;
  fs.writeSync(1, question);
  const bytes = [];
  const one = Buffer.alloc(1);
  while (fs.readSync(0, one, 0, 1, null) && one[0] !== 10) bytes.push(one[0]);
  return Buffer.from(bytes).toString().replace(/\r$/, "");
};
globalThis.prompt ??= (message = "Prompt", preset = "") => ask(`${message}${preset ? ` [${preset}]` : ""} `) || preset || null;
globalThis.confirm ??= (message = "Confirm") => /^y$/i.test(ask(`${message} [y/N] `) ?? "");
globalThis.alert ??= (message = "Alert") => void ask(`${message} [Press Enter] `);
