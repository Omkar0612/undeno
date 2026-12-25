#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findConfig } from "../src/config.mjs";
import { denoShim } from "../src/shim.mjs";

const HELP = `Run your Deno project on Node.js without rewriting it.

  undeno run main.ts [arguments]    run a program ("run" can be left out)
  undeno serve [--port 8000] app.ts serve a module's default export
  undeno task [name]                run a task from deno.json
  undeno test [files or folders]    run Deno.test tests

Options that go before the file name:
  -c, --config <file>    use this deno.json
  --lock <file>          use this deno.lock (--no-lock: use none)
  --frozen               refuse anything that is not in deno.lock
  --env-file[=<file>]    load environment variables
  --watch                restart when a file changes
  --filter <text>        only run tests whose name matches (undeno test)
  --inspect, --inspect-brk, --inspect-wait
  -q, --quiet            do not print the permission warning

Deno's other options, such as --allow-net and --unstable-kv, are accepted and ignored.
undeno does NOT enforce Deno's permissions: the program can do whatever you can do.`;

const fail = (message, code = 1) => {
  console.error(`undeno: ${message}`);
  process.exit(code);
};

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 18)) fail(`needs Node.js 22.18 or later, this is ${process.versions.node}`);

const VALUE_FLAGS = new Set(["-c", "--config", "--filter", "--port", "--host", "--import-map", "--lock", "--location", "--seed", "--log-level", "-L", "--v8-flags", "--ext", "--cert"]);
const IGNORED = /^(-[ARWNESI]|--(allow|deny|ignore|unstable|no-|check|cached-only|reload|parallel|permission-set|trace-leaks|shuffle|coverage|fail-fast|doc|quiet|vendor|node-modules-dir|import-map|location|seed|log-level|v8-flags|ext|cert|minimum-dependency-age)\S*|-[rqLP])/;

function parse(argv) {
  const options = { node: [], scoped: false, all: false };
  let i = 0;
  for (; i < argv.length && argv[i].startsWith("-") && argv[i] !== "-"; i++) {
    let [flag, value] = argv[i].startsWith("--") ? argv[i].split(/=(.*)/s) : [argv[i]];
    if (flag === "--") {
      i++;
      break;
    }
    if (VALUE_FLAGS.has(flag) && value === undefined) value = argv[++i];
    if (["-c", "--config"].includes(flag)) options.config = value;
    else if (flag === "--lock") options.lock = value;
    else if (flag === "--no-lock") options.noLock = true;
    else if (flag === "--frozen") options.frozen = value !== "false";
    else if (flag === "--filter") options.filter = value;
    else if (flag === "--port") options.port = value;
    else if (flag === "--host") options.host = value;
    else if (flag === "--env-file" || flag === "--env") options.node.push(`--env-file-if-exists=${value ?? ".env"}`);
    else if (/^--(watch|inspect(-brk|-wait)?)$/.test(flag)) options.node.push(value === undefined || flag === "--watch" ? flag : `${flag}=${value}`);
    else if (["-A", "--allow-all"].includes(flag)) options.all = true;
    else if (["-q", "--quiet"].includes(flag)) options.quiet = true;
    else if (["-h", "--help"].includes(flag)) options.help = true;
    else if (!IGNORED.test(argv[i])) fail(`does not know the option ${argv[i]}`);
  }
  return { options, rest: argv.slice(i) };
}

const configOptions = ({ config, lock, noLock, frozen }) => ({
  config: config && path.resolve(config),
  lock: lock && path.resolve(lock),
  noLock,
  frozen,
});

function start(nodeArgs, env, options) {
  const register = new URL("../src/register.mjs", import.meta.url).href;
  const args = ["--disable-warning=ExperimentalWarning", "--enable-source-maps", ...options.node, "--import", register, ...nodeArgs];
  const child = spawn(process.execPath, args, {
    stdio: "inherit",
    env: { ...process.env, ...env, UNDENO_OPTIONS: JSON.stringify(configOptions(options)) },
  });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => process.exit(code ?? (signal === "SIGINT" ? 130 : 143)));
}

function warn({ all, quiet }) {
  if (!all && !quiet && !process.env.UNDENO_QUIET) {
    console.error("undeno: Deno's permissions are not enforced. This program can do whatever you can do. (-A hides this)");
  }
}

function run(argv, serve = false) {
  const { options, rest: [file, ...args] } = parse(argv);
  if (options.help || !file) return console.log(HELP);
  const url = /^(https?|jsr|npm|file):/.test(file) ? file : pathToFileURL(path.resolve(file)).href;
  if (/^(https?|jsr|npm):/.test(file)) fail(`can only start a file on this computer, not ${file}`);
  if (!fs.existsSync(fileURLToPath(url))) fail(`file not found: ${file}`);
  warn(options);
  const main = serve ? fileURLToPath(new URL("../src/serve-main.mjs", import.meta.url)) : fileURLToPath(url);
  start([main, ...args], {
    UNDENO_MAIN: url,
    UNDENO_ENTRY_DIR: path.dirname(fileURLToPath(url)),
    ...(serve && { UNDENO_SERVE_PORT: options.port ?? "", UNDENO_SERVE_HOST: options.host ?? "" }),
  }, options);
}

const TEST_FILE = /(^|[._])test\.(m?[tj]s|[tj]sx)$/;
function findTests(target) {
  if (!fs.existsSync(target)) fail(`file not found: ${target}`);
  if (!fs.statSync(target).isDirectory()) return [path.resolve(target)];
  return fs.readdirSync(target, { recursive: true })
    .filter((f) => TEST_FILE.test(path.basename(f)) && !/(^|[\\/])(node_modules|\.git)[\\/]/.test(f))
    .map((f) => path.resolve(target, f)).sort();
}

function test(argv) {
  const { options, rest } = parse(argv);
  if (options.help) return console.log(HELP);
  const files = (rest.length ? rest : ["."]).flatMap(findTests);
  if (!files.length) fail("No test modules found");
  warn(options);
  const { filter } = options;
  const pattern = filter && (/^\/.*\/$/.test(filter) ? filter : filter.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  // node:test starts each file as its own process. One at a time, as in Deno.
  start(["--test", "--test-concurrency=1", ...(pattern ? [`--test-name-pattern=${pattern}`] : []), ...files],
    { UNDENO_ENTRY_DIR: path.dirname(files[0]) }, options);
}

async function task(argv) {
  const { options, rest: [name, ...args] } = parse(argv);
  const { taskDir, tasks } = findConfig(process.cwd(), configOptions(options));
  const describe = (t) => typeof t === "string" ? t : t.command ?? "";
  if (!name) {
    for (const [key, value] of Object.entries(tasks)) console.log(`- ${key}\n    ${describe(value)}`);
    return;
  }
  const done = new Set();
  const runTask = async (key, extra = []) => {
    if (done.has(key)) return;
    done.add(key);
    if (!(key in tasks)) fail(`Task not found: ${key}`);
    for (const dependency of tasks[key].dependencies ?? []) await runTask(dependency);
    const command = describe(tasks[key]);
    if (!command) return;
    const quoted = extra.map((a) => process.platform === "win32" ? `"${a}"` : `'${a.replaceAll("'", `'\\''`)}'`);
    const line = [command, ...quoted].join(" ");
    console.error(`Task ${key} ${line}`);
    const dir = taskDir(key);
    const bins = [path.dirname(denoShim()), path.join(dir, "node_modules", ".bin")];
    const code = await new Promise((resolve) =>
      spawn(line, {
        shell: true,
        stdio: "inherit",
        cwd: dir,
        env: { ...process.env, INIT_CWD: process.cwd(), PATH: [...bins, process.env.PATH].join(path.delimiter) },
      }).on("exit", (code, signal) => resolve(code ?? (signal === "SIGINT" ? 130 : 143)))
    );
    if (code) process.exit(code);
  };
  process.on("SIGINT", () => {}); // the task gets it too, and decides
  await runTask(name, args);
}

const NOT_HERE = {
  fmt: "Try Prettier or Biome.",
  lint: "Try ESLint or Biome.",
  check: "Try TypeScript's tsc.",
  compile: "Try Node's single executable applications.",
  doc: "Try TypeDoc.",
  bench: "Try mitata.",
};
const [command, ...argv] = process.argv.slice(2);
if (command === "run") run(argv);
else if (command === "serve") run(argv, true);
else if (command === "test") test(argv);
else if (command === "task") await task(argv);
else if (["cache", "install", "i"].includes(command)) console.error("undeno: nothing to do, modules are downloaded on first use");
else if (command === "--version" || command === "-V") {
  console.log(`undeno ${JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version}`);
} else if (command in NOT_HERE) fail(`has no "${command}". ${NOT_HERE[command]}`);
else if (command && command !== "--help" && command !== "-h") run(process.argv.slice(2));
else console.log(HELP);
