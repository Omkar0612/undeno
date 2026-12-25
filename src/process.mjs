// Deno.Command on node:child_process.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { errors, translate } from "./errors.mjs";

const stdio = { piped: "pipe", inherit: "inherit", null: "ignore" };
const status = (code, signal) => ({
  success: code === 0,
  code: code ?? 128 + (constants.signals[signal] ?? 0),
  signal: signal ?? null,
});
const collect = async (stream) => new Uint8Array(await new Response(stream).arrayBuffer());

export class Command {
  #file;
  #options;
  constructor(command, options = {}) {
    this.#file = command instanceof URL ? fileURLToPath(command) : command;
    this.#options = options;
  }
  #args(defaults) {
    const { args = [], cwd, env, clearEnv, uid, gid, signal, windowsRawArguments, detached, ...io } = this.#options;
    return [this.#file, args.map(String), {
      cwd: cwd instanceof URL ? fileURLToPath(cwd) : cwd,
      env: { ...(clearEnv ? {} : process.env), ...env },
      uid, gid, signal, detached, killSignal: "SIGTERM",
      windowsVerbatimArguments: windowsRawArguments,
      stdio: ["stdin", "stdout", "stderr"].map((name) => stdio[io[name] ?? defaults[name]]),
    }];
  }
  #fail(e) {
    if (e.code !== "ENOENT") return translate(e);
    const { cwd } = this.#options;
    return new errors.NotFound(cwd && !existsSync(cwd)
      ? `Failed to spawn '${this.#file}': No such cwd '${cwd}'`
      : `Failed to spawn '${this.#file}': entity not found`);
  }
  outputSync() {
    const result = spawnSync(...this.#args({ stdin: "null", stdout: "piped", stderr: "piped" }));
    if (result.error && result.status === null && !result.signal) throw this.#fail(result.error);
    return { ...status(result.status, result.signal), stdout: view(result.stdout), stderr: view(result.stderr) };
  }
  async output() {
    if (this.#options.stdin === "piped") {
      throw new TypeError("If 'stdin' is piped, use 'spawn()' instead of 'output()'");
    }
    return await new Command(this.#file, { stdin: "null", stdout: "piped", stderr: "piped", ...this.#options }).spawn().output();
  }
  spawn() {
    const child = spawn(...this.#args({ stdin: "inherit", stdout: "inherit", stderr: "inherit" }));
    const done = new Promise((resolve, reject) => {
      child.once("error", (e) => e.name !== "AbortError" && reject(this.#fail(e)));
      child.once("exit", (code, signal) => resolve(status(code, signal)));
    });
    if (child.pid === undefined) {
      done.catch(() => {});
      // Node reports a missing program later. Deno throws right away, and callers rely on that.
      const { cwd } = this.#options;
      const blocked = /[\\/]/.test(this.#file) && existsSync(this.#file) && (!cwd || existsSync(cwd));
      throw this.#fail({ code: blocked ? "EACCES" : "ENOENT", syscall: "spawn", path: this.#file });
    }
    return new ChildProcess(child, done);
  }
}
const view = (buffer) => new Uint8Array(buffer ?? []);

export class ChildProcess {
  #child;
  #streams = {};
  constructor(child, done) {
    this.#child = child;
    this.pid = child.pid;
    this.status = done;
    for (const name of ["stdout", "stderr"]) {
      if (!child[name]) continue;
      const stream = Readable.toWeb(child[name]);
      stream.bytes = () => collect(stream);
      stream.text = async () => new TextDecoder().decode(await collect(stream));
      stream.json = async () => JSON.parse(await stream.text());
      stream.arrayBuffer = async () => (await collect(stream)).buffer;
      this.#streams[name] = stream;
    }
    if (child.stdin) this.#streams.stdin = Writable.toWeb(child.stdin);
  }
  #stream(name) {
    if (!this.#streams[name]) throw new TypeError(`Cannot get '${name}': '${name}' is not piped`);
    return this.#streams[name];
  }
  get stdin() {
    return this.#stream("stdin");
  }
  get stdout() {
    return this.#stream("stdout");
  }
  get stderr() {
    return this.#stream("stderr");
  }
  async output() {
    const { stdout, stderr } = this.#streams;
    const [result, out, err] = await Promise.all([this.status, stdout ? collect(stdout) : null, stderr ? collect(stderr) : null]);
    const missing = (name) => ({ get: () => this.#stream(name) });
    return Object.defineProperties({ ...result }, {
      stdout: out ? { value: out, enumerable: true } : missing("stdout"),
      stderr: err ? { value: err, enumerable: true } : missing("stderr"),
    });
  }
  kill(signal = "SIGTERM") {
    if (this.#child.exitCode !== null || this.#child.signalCode !== null) throw new TypeError("Child process has already terminated");
    this.#child.kill(signal);
  }
  ref() {
    this.#child.ref();
  }
  unref() {
    this.#child.unref();
  }
  async [Symbol.asyncDispose]() {
    try {
      this.kill();
    } catch { /* it already ended */ }
    await this.status;
  }
}
