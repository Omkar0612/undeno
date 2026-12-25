// Deno.openKv on node:sqlite. Keys sort the way Deno sorts them.
// The file is undeno's own format. It cannot open a database file that Deno wrote.
import path from "node:path";
import { deserialize, serialize } from "node:v8";
import { cacheDir, sha256 } from "./remote.mjs";
import fs from "node:fs";
import { NotInUndeno } from "./errors.mjs";

export class KvU64 {
  constructor(value) {
    if (typeof value !== "bigint") throw new TypeError(`Value must be a bigint: received ${typeof value}`);
    if (value < 0n) throw new RangeError(`Value must be a positive bigint: received ${value}`);
    if (value > 0xffffffffffffffffn) throw new RangeError("Value must fit in a 64-bit unsigned integer");
    this.value = value;
    Object.freeze(this);
  }
  valueOf() {
    return this.value;
  }
  toString() {
    return this.value.toString();
  }
}

// Parts sort by type first: Uint8Array, string, bigint, number, boolean.
// Deno's documentation puts number before bigint, but Deno itself does not. See parity/cases/kv.ts.
const BYTES = 1, STRING = 2, BIGINT = 3, NUMBER = 4, FALSE = 5, TRUE = 6;

function escaped(type, data) {
  const out = [type];
  for (const byte of data) byte === 0 ? out.push(0, 0xff) : out.push(byte);
  return Buffer.from([...out, 0]);
}

function encodeBigint(value) {
  const negative = value < 0n;
  let hex = (negative ? -value : value).toString(16);
  if (hex.length % 2) hex = "0" + hex;
  const digits = Buffer.from(hex, "hex");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(digits.length);
  const body = Buffer.concat([length, digits]);
  return Buffer.concat([Buffer.from([BIGINT, negative ? 0 : 1]), negative ? body.map((b) => 255 - b) : body]);
}

function encodePart(part) {
  if (part instanceof Uint8Array) return escaped(BYTES, part);
  if (typeof part === "string") return escaped(STRING, Buffer.from(part, "utf8"));
  if (typeof part === "bigint") return encodeBigint(part);
  if (typeof part === "boolean") return Buffer.from([part ? TRUE : FALSE]);
  if (typeof part === "number") {
    const out = Buffer.alloc(9);
    out[0] = NUMBER;
    out.writeDoubleBE(part, 1);
    if (out[1] & 0x80) for (let i = 1; i < 9; i++) out[i] ^= 0xff;
    else out[1] ^= 0x80;
    return out;
  }
  throw new TypeError("Key part must be a string, number, bigint, boolean or Uint8Array");
}

export function encodeKey(key) {
  if (!Array.isArray(key)) throw new TypeError("Key must be an array");
  return Buffer.concat(key.map(encodePart));
}

const pack = (value) => serialize(value instanceof KvU64 ? { u64: value.value } : { v: value });
const unpack = (blob) => {
  const box = deserialize(blob);
  return "u64" in box ? new KvU64(box.u64) : box.v;
};
const stamp = (n) => BigInt(n).toString(16).padStart(20, "0");
const requireKey = (key) => {
  if (!key?.length) throw new TypeError("Key cannot be empty");
  return encodeKey(key);
};
const after = (prefix) => Buffer.concat([prefix, Buffer.from([0xff])]);

class AtomicOperation {
  #kv;
  #checks = [];
  #changes = [];
  constructor(kv) {
    this.#kv = kv;
  }
  check(...checks) {
    for (const { key, versionstamp } of checks) this.#checks.push([requireKey(key), versionstamp]);
    return this;
  }
  mutate(...changes) {
    for (const c of changes) this.#changes.push({ ...c, id: requireKey(c.key) });
    return this;
  }
  set(key, value, options) {
    return this.mutate({ type: "set", key, value, expireIn: options?.expireIn });
  }
  delete(key) {
    return this.mutate({ type: "delete", key });
  }
  sum(key, n) {
    return this.mutate({ type: "sum", key, value: new KvU64(n) });
  }
  min(key, n) {
    return this.mutate({ type: "min", key, value: new KvU64(n) });
  }
  max(key, n) {
    return this.mutate({ type: "max", key, value: new KvU64(n) });
  }
  enqueue() {
    throw new NotInUndeno("Kv.enqueue");
  }
  async commit() {
    return this.#kv[commit](this.#checks, this.#changes);
  }
}

class KvListIterator {
  #next;
  #cursor = "";
  constructor(rows) {
    const self = this;
    const generator = (async function* () {
      for (const { cursor, entry } of rows()) {
        self.#cursor = cursor;
        yield entry;
      }
    })();
    this.#next = () => generator.next();
  }
  get cursor() {
    return this.#cursor;
  }
  next() {
    return this.#next();
  }
  [Symbol.asyncIterator]() {
    return this;
  }
}

const commit = Symbol("commit");
export class Kv {
  #db;
  #sql;
  constructor(db) {
    this.#db = db;
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS kv (id BLOB PRIMARY KEY, key BLOB NOT NULL, value BLOB NOT NULL, version INTEGER NOT NULL, expires INTEGER) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS counter (n INTEGER NOT NULL);
      INSERT INTO counter SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM counter);`);
    this.#sql = {
      get: db.prepare("SELECT value, version FROM kv WHERE id = ? AND (expires IS NULL OR expires > ?)"),
      set: db.prepare("INSERT OR REPLACE INTO kv (id, key, value, version, expires) VALUES (?, ?, ?, ?, ?)"),
      delete: db.prepare("DELETE FROM kv WHERE id = ?"),
      expire: db.prepare("DELETE FROM kv WHERE expires <= ?"),
      next: db.prepare("UPDATE counter SET n = n + 1 RETURNING n"),
      up: db.prepare("SELECT * FROM kv WHERE id >= ? AND id < ? AND (expires IS NULL OR expires > ?) ORDER BY id LIMIT ?"),
      down: db.prepare("SELECT * FROM kv WHERE id >= ? AND id < ? AND (expires IS NULL OR expires > ?) ORDER BY id DESC LIMIT ?"),
    };
  }
  #read(key) {
    const row = this.#sql.get.get(requireKey(key), Date.now());
    return row ? { key, value: unpack(row.value), versionstamp: stamp(row.version) } : { key, value: null, versionstamp: null };
  }
  async get(key) {
    return this.#read(key);
  }
  async getMany(keys) {
    return keys.map((key) => this.#read(key));
  }
  async set(key, value, options) {
    return this.atomic().set(key, value, options).commit();
  }
  async delete(key) {
    await this.atomic().delete(key).commit();
  }
  atomic() {
    return new AtomicOperation(this);
  }
  [commit](checks, changes) {
    const { get, set, next, expire } = this.#sql;
    const now = Date.now();
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      expire.run(now);
      for (const [id, expected] of checks) {
        const row = get.get(id, now);
        if ((row ? stamp(row.version) : null) !== expected) {
          this.#db.exec("ROLLBACK");
          return { ok: false };
        }
      }
      const version = next.get().n;
      for (const { type, id, key, value, expireIn } of changes) {
        if (type === "delete") {
          this.#sql.delete.run(id);
          continue;
        }
        let result = value;
        if (type !== "set") {
          const row = get.get(id, now);
          const old = row && unpack(row.value);
          if (row && !(old instanceof KvU64)) {
            throw new TypeError(`Failed to perform '${type}' mutation on a non-U64 value in the database`);
          }
          const [a, b] = [old?.value, value.value];
          if (row) result = new KvU64(type === "sum" ? BigInt.asUintN(64, a + b) : (type === "min") === (a < b) ? a : b);
        }
        const expires = expireIn === undefined ? null : now + expireIn;
        const blob = pack(result);
        if (blob.byteLength > 65536 + 16) throw new TypeError("Value too large (max 65536 bytes)");
        set.run(id, serialize(key), blob, version, expires);
      }
      this.#db.exec("COMMIT");
      return { ok: true, versionstamp: stamp(version) };
    } catch (e) {
      if (this.#db.isTransaction ?? true) this.#db.exec("ROLLBACK");
      throw e;
    }
  }
  list(selector, { limit = Infinity, reverse = false, cursor } = {}) {
    const prefix = "prefix" in selector ? encodeKey(selector.prefix) : null;
    let from = "start" in selector ? encodeKey(selector.start) : Buffer.concat([prefix, Buffer.from([0])]);
    let to = "end" in selector ? encodeKey(selector.end) : after(prefix);
    if (Buffer.compare(from, to) > 0) throw new TypeError("Start key is greater than end key");
    if (cursor) {
      const last = Buffer.from(cursor, "base64url");
      if (reverse) to = last;
      else from = Buffer.concat([last, Buffer.from([0])]);
    }
    const query = reverse ? this.#sql.down : this.#sql.up;
    return new KvListIterator(function* () {
      while (limit > 0) {
        const page = query.all(from, to, Date.now(), Math.min(limit, 500));
        for (const row of page) {
          yield {
            cursor: Buffer.from(row.id).toString("base64url"),
            entry: { key: deserialize(row.key), value: unpack(row.value), versionstamp: stamp(row.version) },
          };
        }
        limit -= page.length;
        if (page.length < 500) return;
        const last = Buffer.from(page.at(-1).id);
        if (reverse) to = last;
        else from = Buffer.concat([last, Buffer.from([0])]);
      }
    });
  }
  enqueue() {
    throw new NotInUndeno("Kv.enqueue");
  }
  listenQueue() {
    throw new NotInUndeno("Kv.listenQueue");
  }
  watch() {
    throw new NotInUndeno("Kv.watch");
  }
  close() {
    this.#db.close();
  }
  [Symbol.dispose]() {
    this.close();
  }
}

export async function openKv(file) {
  if (/^https?:/.test(file ?? "")) throw new NotInUndeno("A remote KV database");
  const { DatabaseSync } = await import("node:sqlite");
  // Like Deno, a program without a path gets a database of its own.
  file ??= process.env.UNDENO_KV ??
    path.join(cacheDir, "kv", sha256(process.env.UNDENO_MAIN ?? process.cwd()).slice(0, 16) + ".sqlite");
  if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  return new Kv(new DatabaseSync(file));
}
export { AtomicOperation, KvListIterator };
