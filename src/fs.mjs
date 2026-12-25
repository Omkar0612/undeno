// Deno's file functions on top of node:fs. Each async function has a Sync twin built from the same options.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isatty } from "node:tty";
import { errors, translate } from "./errors.mjs";

const p = (value) => value instanceof URL ? fileURLToPath(value) : value;
const call = (operation, file, run) => {
  try {
    return run();
  } catch (e) {
    throw translate(e, operation, file);
  }
};
const callAsync = async (operation, file, run) => {
  try {
    return await run();
  } catch (e) {
    throw translate(e, operation, file);
  }
};

/** Builds `name` and `nameSync` from one description of the call. */
function pair(name, node, { args = (...a) => a, result = (r) => r } = {}) {
  return {
    [name]: (...a) => callAsync(name.toLowerCase(), p(a[0]), async () => result(await fs.promises[node](...args(...a.map(p))))),
    [name + "Sync"]: (...a) => call(name.toLowerCase(), p(a[0]), () => result(fs[node + "Sync"](...args(...a.map(p))))),
  };
}

const bytes = (buffer) => new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
const info = (s) => ({
  isFile: s.isFile(),
  isDirectory: s.isDirectory(),
  isSymlink: s.isSymbolicLink(),
  size: s.size,
  mtime: s.mtime,
  atime: s.atime,
  birthtime: s.birthtime,
  ctime: s.ctime,
  dev: s.dev,
  ino: s.ino,
  mode: s.mode,
  nlink: s.nlink,
  uid: s.uid,
  gid: s.gid,
  rdev: s.rdev,
  blksize: s.blksize,
  blocks: s.blocks,
  isBlockDevice: s.isBlockDevice(),
  isCharDevice: s.isCharacterDevice(),
  isFifo: s.isFIFO(),
  isSocket: s.isSocket(),
});
const entry = (d) => ({
  name: d.name,
  isFile: d.isFile(),
  isDirectory: d.isDirectory(),
  isSymlink: d.isSymbolicLink(),
});

function writeArgs(file, data, options = {}) {
  const { append = false, create = true, createNew = false, mode, signal } = options;
  const { O_WRONLY, O_CREAT, O_EXCL, O_APPEND, O_TRUNC } = fs.constants;
  const flag = O_WRONLY | (append ? O_APPEND : O_TRUNC) | (createNew ? O_CREAT | O_EXCL : create ? O_CREAT : 0);
  return [file, data, { flag, mode, signal }];
}
const setMode = (args, chmod) => args[2].mode === undefined ? undefined : chmod(args[0], args[2].mode);

async function writeFile(file, data, options) {
  const args = writeArgs(p(file), data, options);
  await callAsync("writefile", args[0], async () => {
    if (data instanceof ReadableStream) {
      const handle = await fs.promises.open(args[0], args[2].flag, args[2].mode);
      try {
        for await (const chunk of data) await handle.writeFile(chunk);
      } finally {
        await handle.close();
      }
    } else await fs.promises.writeFile(...args);
    await setMode(args, fs.promises.chmod);
  });
}
function writeFileSync(file, data, options) {
  const args = writeArgs(p(file), data, options);
  call("writefile", args[0], () => {
    fs.writeFileSync(...args);
    setMode(args, fs.chmodSync);
  });
}

const removeArgs = (file, options) => [file, !!options?.recursive];
async function remove(file, options) {
  const [target, recursive] = removeArgs(p(file), options);
  await callAsync("remove", target, async () => {
    const isDirectory = (await fs.promises.lstat(target)).isDirectory();
    if (recursive) await fs.promises.rm(target, { recursive });
    else await (isDirectory ? fs.promises.rmdir(target) : fs.promises.unlink(target));
  });
}
function removeSync(file, options) {
  const [target, recursive] = removeArgs(p(file), options);
  call("remove", target, () => {
    const isDirectory = fs.lstatSync(target).isDirectory();
    if (recursive) fs.rmSync(target, { recursive });
    else isDirectory ? fs.rmdirSync(target) : fs.unlinkSync(target);
  });
}

const temp = ({ dir = os.tmpdir(), prefix = "", suffix = "" } = {}) =>
  path.join(dir, prefix + crypto.randomUUID().replaceAll("-", "").slice(0, 16) + suffix);
const tempDir = (o) => [temp(o), { mode: 0o700 }];
const tempFile = (o) => [temp(o), "", { flag: "wx", mode: 0o600 }];

export const SeekMode = { Start: 0, Current: 1, End: 2, 0: "Start", 1: "Current", 2: "End" };

export class FsFile {
  #fd;
  #position = 0;
  #append;
  #readable;
  #writable;
  constructor(fd, append = false) {
    this.#fd = fd;
    this.#append = append;
  }
  readSync(buffer) {
    if (!buffer.byteLength) return 0;
    const n = call("read", undefined, () => fs.readSync(this.#fd, buffer, 0, buffer.byteLength, this.#position));
    this.#position += n;
    return n || null;
  }
  async read(buffer) {
    if (!buffer.byteLength) return 0;
    const n = await new Promise((done, fail) =>
      fs.read(this.#fd, buffer, 0, buffer.byteLength, this.#position, (e, n) => e ? fail(translate(e)) : done(n))
    );
    this.#position += n;
    return n || null;
  }
  writeSync(data) {
    const n = call("write", undefined, () =>
      fs.writeSync(this.#fd, data, 0, data.byteLength, this.#append ? null : this.#position));
    this.#position = this.#append ? fs.fstatSync(this.#fd).size : this.#position + n;
    return n;
  }
  async write(data) {
    const n = await new Promise((done, fail) =>
      fs.write(this.#fd, data, 0, data.byteLength, this.#append ? null : this.#position, (e, n) =>
        e ? fail(translate(e)) : done(n))
    );
    this.#position = this.#append ? fs.fstatSync(this.#fd).size : this.#position + n;
    return n;
  }
  seekSync(offset, whence) {
    const base = whence === SeekMode.Start ? 0 : whence === SeekMode.Current ? this.#position : fs.fstatSync(this.#fd).size;
    if (base + Number(offset) < 0) throw new TypeError("Invalid argument (os error 22)");
    return this.#position = base + Number(offset);
  }
  async seek(offset, whence) {
    return this.seekSync(offset, whence);
  }
  statSync() {
    return info(fs.fstatSync(this.#fd));
  }
  async stat() {
    return this.statSync();
  }
  truncateSync(length = 0) {
    call("truncate", undefined, () => fs.ftruncateSync(this.#fd, length));
  }
  async truncate(length) {
    this.truncateSync(length);
  }
  syncSync() {
    fs.fsyncSync(this.#fd);
  }
  async sync() {
    this.syncSync();
  }
  syncDataSync() {
    fs.fdatasyncSync(this.#fd);
  }
  async syncData() {
    this.syncDataSync();
  }
  utimeSync(atime, mtime) {
    fs.futimesSync(this.#fd, atime, mtime);
  }
  async utime(atime, mtime) {
    this.utimeSync(atime, mtime);
  }
  isTerminal() {
    return isatty(this.#fd);
  }
  close() {
    if (this.#fd === null) throw new errors.BadResource("Bad resource ID");
    fs.closeSync(this.#fd);
    this.#fd = null;
  }
  [Symbol.dispose]() {
    if (this.#fd !== null) this.close();
  }
  get readable() {
    return this.#readable ??= new ReadableStream({
      type: "bytes",
      autoAllocateChunkSize: 65536,
      pull: async (controller) => {
        const view = controller.byobRequest.view;
        const n = await this.read(view);
        if (n === null) {
          this[Symbol.dispose]();
          controller.close();
        }
        controller.byobRequest.respond(n ?? 0);
      },
      cancel: () => this[Symbol.dispose](),
    });
  }
  get writable() {
    return this.#writable ??= new WritableStream({
      write: async (chunk) => {
        for (let sent = 0; sent < chunk.byteLength;) sent += await this.write(chunk.subarray(sent));
      },
      close: () => this[Symbol.dispose](),
      abort: () => this[Symbol.dispose](),
    });
  }
}

function openFlags({ read, write, append, truncate, create, createNew } = { read: true }) {
  if (!(read || write || append)) throw new Error("Cannot open file: at least one of 'read', 'write' or 'append' must be true");
  if (truncate && !write) throw new Error("'truncate' option requires 'write' to be true");
  if ((create || createNew) && !(write || append)) throw new Error("'create' or 'createNew' options require 'write' or 'append' to be true");
  const c = fs.constants;
  return (read && (write || append) ? c.O_RDWR : write || append ? c.O_WRONLY : c.O_RDONLY) | (append ? c.O_APPEND : 0) |
    (truncate ? c.O_TRUNC : 0) | (createNew ? c.O_CREAT | c.O_EXCL : create ? c.O_CREAT : 0);
}
const openSync = (file, options) => {
  const flags = openFlags(options && { ...options, read: options.read ?? !(options.write || options.append) });
  return call("open", p(file), () => new FsFile(fs.openSync(p(file), flags, options?.mode), options?.append));
};
const createOptions = { read: true, write: true, truncate: true, create: true };

function watchFs(paths, { recursive = true } = {}) {
  const queue = [];
  let wake = () => {};
  let closed = false;
  const watchers = [paths].flat().map((dir) =>
    call("watch", dir, () =>
      fs.watch(p(dir), { recursive }, (type, name) => {
        const file = path.resolve(p(dir), name ?? "");
        const kind = type === "change" ? "modify" : fs.existsSync(file) ? "create" : "remove";
        queue.push({ kind, paths: [file], flag: undefined });
        wake();
      }))
  );
  const watcher = {
    close() {
      closed = true;
      watchers.forEach((w) => w.close());
      wake();
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (queue.length) yield queue.shift();
        if (closed) return;
        await new Promise((done) => wake = done);
      }
    },
    [Symbol.dispose]() {
      if (!closed) watcher.close();
    },
  };
  return watcher;
}

export const fileApi = {
  ...pair("readFile", "readFile", { args: (f, o) => [f, { signal: o?.signal }], result: bytes }),
  ...pair("readTextFile", "readFile", { args: (f, o) => [f, { encoding: "utf8", signal: o?.signal }] }),
  writeFile,
  writeFileSync,
  writeTextFile: (f, data, o) =>
    writeFile(f, data instanceof ReadableStream ? data.pipeThrough(new TextEncoderStream()) : String(data), o),
  writeTextFileSync: (f, data, o) => writeFileSync(f, String(data), o),
  ...pair("mkdir", "mkdir", { args: (f, o) => [f, { recursive: !!o?.recursive, mode: o?.mode }], result: () => {} }),
  ...pair("rename", "rename"),
  ...pair("copyFile", "copyFile"),
  ...pair("stat", "stat", { args: (f) => [f], result: info }),
  ...pair("lstat", "lstat", { args: (f) => [f], result: info }),
  ...pair("readLink", "readlink", { args: (f) => [f] }),
  ...pair("realPath", "realpath", { args: (f) => [f] }),
  ...pair("link", "link"),
  ...pair("symlink", "symlink", { args: (from, to, o) => [from, to, o?.type] }),
  ...pair("truncate", "truncate"),
  ...pair("chmod", "chmod"),
  ...pair("chown", "chown", { args: (f, uid, gid) => [f, uid ?? -1, gid ?? -1] }),
  ...pair("utime", "utimes"),
  remove,
  removeSync,
  async *readDir(dir) {
    const entries = await callAsync("readdir", p(dir), () => fs.promises.readdir(p(dir), { withFileTypes: true }));
    yield* entries.map(entry);
  },
  readDirSync: (dir) => call("readdir", p(dir), () => fs.readdirSync(p(dir), { withFileTypes: true }).map(entry)[Symbol.iterator]()),
  open: async (file, options) => openSync(file, options),
  openSync,
  create: async (file) => openSync(file, createOptions),
  createSync: (file) => openSync(file, createOptions),
  watchFs,
};

const make = (args, run) => (run(...args), args[0]);
fileApi.makeTempDirSync = (o) => call("mktemp", o?.dir, () => make(tempDir(o), fs.mkdirSync));
fileApi.makeTempFileSync = (o) => call("mktemp", o?.dir, () => make(tempFile(o), fs.writeFileSync));
fileApi.makeTempDir = async (o) => fileApi.makeTempDirSync(o);
fileApi.makeTempFile = async (o) => fileApi.makeTempFileSync(o);
