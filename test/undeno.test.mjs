import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { after, before, test } from "node:test";
import { mapSpecifier, parseJsonc } from "../src/config.mjs";
import { parseSchedule } from "../src/cron.mjs";
import { bounds, lockedVersion, readLock } from "../src/lock.mjs";
import { parseNpm } from "../src/npm.mjs";
import { pickVersion } from "../src/remote.mjs";

const cli = path.join(import.meta.dirname, "..", "bin", "undeno.mjs");
const cache = fs.mkdtempSync(path.join(os.tmpdir(), "undeno-cache-"));
let site;
let base;

/** Writes a project to a new folder. */
function project(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "undeno-test-")));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  }
  return dir;
}
// The test server lives in this process, so the command must not block it.
const undeno = (dir, ...args) => new Promise((resolve) => {
  const env = { ...process.env, UNDENO_DIR: cache, JSR_URL: base + "/jsr/", NO_COLOR: "1" };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [cli, ...args], { cwd: dir, env });
  let [out, err] = ["", ""];
  child.stdout.on("data", (d) => out += d);
  child.stderr.on("data", (d) => err += d);
  child.on("close", (code) => resolve({ code, out, err }));
});

const hash = (text) => createHash("sha256").update(text).digest("hex");
const greet = 'import { name } from "./name.ts";\nexport const hello = (): string => `hello ${name}`;\n';
const nameTs = 'export const name: string = "jsr";\n';
const older = 'export const hello = (): string => "older";\n';
const pages = {
  "/old/mod.ts": { redirect: "/new/mod.ts" },
  "/new/mod.ts": { body: 'import { n } from "./dep.ts"; export const total: number = n + 1;' },
  "/new/dep.ts": { body: "export const n: number = 41;" },
  "/data.json": { body: '{"a":1}' },
  "/jsr/@me/greet/meta.json": { body: JSON.stringify({ versions: { "1.0.0": {}, "1.2.0": {}, "1.3.0": { yanked: true }, "2.0.0": {} } }) },
  "/jsr/@me/greet/1.2.0_meta.json": {
    body: JSON.stringify({
      exports: { ".": "./mod.ts", "./name": "./name.ts" },
      manifest: { "/mod.ts": { checksum: `sha256-${hash(greet)}` }, "/name.ts": { checksum: `sha256-${hash(nameTs)}` } },
    }),
  },
  "/jsr/@me/greet/1.0.0_meta.json": {
    body: JSON.stringify({ exports: { ".": "./mod.ts" }, manifest: { "/mod.ts": { checksum: `sha256-${hash(older)}` } } }),
  },
  "/jsr/@me/greet/1.0.0/mod.ts": { body: older },
  "/jsr/@me/greet/2.0.0_meta.json": {
    body: JSON.stringify({ exports: { ".": "./mod.ts" }, manifest: { "/mod.ts": { checksum: `sha256-${hash("other")}` } } }),
  },
  "/jsr/@me/greet/1.2.0/mod.ts": { body: greet },
  "/jsr/@me/greet/1.2.0/name.ts": { body: nameTs },
  "/jsr/@me/greet/2.0.0/mod.ts": { body: "changed" },
};
before(async () => {
  site = http.createServer((req, res) => {
    const page = pages[req.url];
    if (!page) return res.writeHead(404).end();
    if (page.redirect) return res.writeHead(302, { location: page.redirect }).end();
    res.writeHead(200, { "content-type": "application/typescript" }).end(page.body);
  });
  await new Promise((done) => site.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${site.address().port}`;
});
after(() => site.close());

test("deno.jsonc", () => {
  assert.deepEqual(parseJsonc('{ // note\n "a": "x // y", /* b */ "c": [1, 2,], "d": ",]", }'), { a: "x // y", c: [1, 2], d: ",]" });
});

test("import map", () => {
  const config = {
    imports: { "@/": "file:///p/src/", "@/x/": "file:///p/other/", std: "jsr:@std/path@1", "preact": "npm:preact@10", lib: "file:///p/lib.ts", "u/": "https://x.dev/" },
  };
  const to = (s) => mapSpecifier(s, config);
  assert.equal(to("@/a.ts"), "file:///p/src/a.ts");
  assert.equal(to("@/x/a.ts"), "file:///p/other/a.ts");
  assert.equal(to("std"), "jsr:@std/path@1");
  assert.equal(to("std/posix"), "jsr:@std/path@1/posix");
  assert.equal(to("preact/hooks"), "npm:preact@10/hooks");
  assert.equal(to("lib"), "file:///p/lib.ts");
  assert.equal(to("lib/x"), "lib/x");
  assert.equal(to("u/a.ts"), "https://x.dev/a.ts");
  assert.equal(to("./a.ts"), "./a.ts");
});

test("npm specifiers", () => {
  assert.deepEqual(parseNpm("npm:@a/b@^1.2/c/d"), { name: "@a/b", version: "^1.2", subpath: "/c/d" });
  assert.deepEqual(parseNpm("npm:a"), { name: "a", version: "", subpath: "" });
  assert.throws(() => parseNpm("npm:"));
});

test("version ranges", () => {
  const all = ["0.2.1", "0.2.9", "0.3.0", "1.0.0", "1.2.0", "1.2.10", "1.2.9", "1.10.0", "2.0.0-rc.1", "2.0.0-rc.2"];
  for (const [range, expected] of Object.entries({
    "1": "1.10.0", "^1.0.0": "1.10.0", "~1.2.0": "1.2.10", "1.2": "1.2.10", "1.2.9": "1.2.9", "^0.2.0": "0.2.9", "0.2": "0.2.9",
    "*": "1.10.0", "": "1.10.0", "^2.0.0-rc.1": "2.0.0-rc.2", "2": undefined, "3": undefined, "1.2.3": undefined, "^0.2": "0.2.9",
  })) assert.equal(pickVersion(range, all), expected, range);
  assert.throws(() => pickVersion(">=1 <3", all), /version range/);
});

test("cron weekdays count from Sunday = 1", () => {
  const sunday = new Date("2026-12-27T11:00:00Z");
  assert.equal(parseSchedule("0 11 * * 1")(sunday), true);
  assert.equal(parseSchedule("0 11 * * 2")(sunday), false);
  assert.equal(parseSchedule("0 11 * * SAT-MON")(sunday), true);
  assert.equal(parseSchedule("0 11 1 * SUN")(sunday), true, "either day matches");
  assert.equal(parseSchedule("0 11 1 * MON")(sunday), false);
  assert.equal(parseSchedule("0 12 * * *")(sunday), false);
  assert.equal(parseSchedule({ hour: { every: 11 }, minute: 0 })(sunday), true);
});

test("https imports follow redirects and are cached", async () => {
  const dir = project({ "main.ts": `import { total } from "${base}/old/mod.ts"; console.log(total);` });
  const first = await undeno(dir, "run", "-A", "main.ts");
  assert.deepEqual([first.out, first.code], ["42\n", 0], first.err);
  const saved = pages["/new/dep.ts"];
  delete pages["/new/dep.ts"];
  assert.equal((await undeno(dir, "run", "-A", "main.ts")).out, "42\n");
  pages["/new/dep.ts"] = saved;
});

test("deno.lock is respected", async () => {
  const main = `import { n } from "${base}/new/dep.ts"; console.log(n);`;
  const good = project({ "main.ts": main, "deno.json": {}, "deno.lock": { remote: { [`${base}/new/dep.ts`]: hash(pages["/new/dep.ts"].body) } } });
  assert.equal((await undeno(good, "run", "-A", "main.ts")).out, "41\n");
  const bad = project({ "main.ts": main, "deno.json": {}, "deno.lock": { remote: { [`${base}/new/dep.ts`]: "0".repeat(64) } } });
  const result = await undeno(bad, "run", "-A", "main.ts");
  assert.equal(result.out, "");
  assert.match(result.err, /does not match deno\.lock/);
});

test("jsr packages", async () => {
  const dir = project({
    "deno.json": { imports: { greet: "jsr:@me/greet@^1.0.0" } },
    "main.ts": 'import { hello } from "greet"; import { name } from "greet/name"; import "jsr:@me/greet@1/"; console.log(hello(), name);',
    "bad.ts": 'import "jsr:@me/greet@2";',
    "none.ts": 'import "jsr:@me/greet@9";',
  });
  const good = await undeno(dir, "run", "-A", "main.ts");
  assert.equal(good.out, "hello jsr jsr\n", good.err);
  assert.match((await undeno(dir, "run", "-A", "bad.ts")).err, /does not match the checksum JSR published/);
  assert.match((await undeno(dir, "run", "-A", "none.ts")).err, /JSR has no version of @me\/greet that fits "9"/);
});

test("ranges that mean the same", () => {
  for (const same of [["1", "^1.0.0", "1.x", "1.x.x"], ["~0.2.1", "^0.2.1"], ["1.2", "~1.2.0", "1.2.x"], ["", "*", "latest"], ["0.31", "~0.31.0"]]) {
    assert.equal(new Set(same.map(bounds)).size, 1, same.join(" "));
  }
  for (const [a, b] of [["1.2.3", "^1.2.3"], ["^1.0.0", "^1.0.1"], ["^0.2.1", "^0.2.0"], ["2.0.0-rc.1", "2.0.0"], ["^1", "^2"]]) {
    assert.notEqual(bounds(a), bounds(b), `${a} ${b}`);
  }
});

test("deno.lock of every version", () => {
  const dir = project({
    "2.lock": { version: "2", remote: {}, npm: { specifiers: { "a@^1.0.0": "a@1.2.3" }, packages: { "a@1.2.3": { integrity: "x" } } } },
    "3.lock": { version: "3", packages: { specifiers: { "jsr:@s/p@^1": "jsr:@s/p@1.0.8", "npm:a@1": "npm:a@1.2.3_b@2.0.0" },
      jsr: { "@s/p@1.0.8": { integrity: "y" } }, npm: { "a@1.2.3_b@2.0.0": { integrity: "x" } } }, remote: {} },
    "5.lock": { version: "5", specifiers: { "jsr:@s/p@1": "1.0.8", "npm:a@1": "1.2.3_b@2.0.0" },
      jsr: { "@s/p@1.0.8": { integrity: "y" } }, npm: { "a@1.2.3_b@2.0.0": { integrity: "x" } } },
  });
  for (const version of [2, 3, 5]) {
    const lock = readLock(path.join(dir, `${version}.lock`));
    assert.equal(lockedVersion(lock, "npm:a", "^1.0.0"), "1.2.3");
    assert.equal(lock.npm["a@1.2.3"], "x");
    if (version > 2) assert.deepEqual([lockedVersion(lock, "jsr:@s/p", "^1.0.0"), lock.jsr["@s/p@1.0.8"]], ["1.0.8", "y"]);
  }
});

test("a locked version stays, although there is a newer one", async () => {
  const files = {
    "deno.json": { imports: { greet: "jsr:@me/greet@^1.0.0" } },
    "main.ts": 'import { hello } from "greet"; console.log(hello());',
    "deno.lock": { version: "5", specifiers: { "jsr:@me/greet@1": "1.0.0" } },
  };
  const dir = project(files);
  assert.equal((await undeno(dir, "run", "-A", "main.ts")).out, "older\n");
  assert.equal((await undeno(dir, "run", "-A", "--no-lock", "main.ts")).out, "hello jsr\n");
  assert.match((await undeno(dir, "run", "-A", "--frozen", "main.ts")).err, /is not in deno\.lock/);
  const other = project({ ...files, "deno.lock": "", "other.lock": files["deno.lock"] });
  fs.rmSync(path.join(other, "deno.lock"));
  assert.equal((await undeno(other, "run", "-A", "--lock=other.lock", "main.ts")).out, "older\n");
  assert.equal((await undeno(other, "run", "-A", "--lock", "other.lock", "main.ts")).out, "older\n");
  fs.writeFileSync(path.join(other, "deno.json"), JSON.stringify({ ...files["deno.json"], lock: "other.lock" }));
  assert.equal((await undeno(other, "run", "-A", "main.ts")).out, "older\n");
  fs.writeFileSync(path.join(other, "deno.json"), JSON.stringify({ ...files["deno.json"], lock: { path: "other.lock", frozen: true } }));
  assert.match((await undeno(other, "run", "-A", "main.ts")).err, /is not in deno\.lock/);
});

test("deno.lock redirects", async () => {
  const dir = project({
    "main.ts": `import { n } from "${base}/moved.ts"; console.log(n);`,
    "deno.json": {},
    "deno.lock": { redirects: { [`${base}/moved.ts`]: `${base}/new/dep.ts` }, remote: { [`${base}/new/dep.ts`]: hash(pages["/new/dep.ts"].body) } },
  });
  assert.equal((await undeno(dir, "run", "-A", "--frozen", "main.ts")).out, "41\n");
});

test("npm packages have to match deno.lock", async () => {
  const main = 'import kleur from "npm:kleur@4.1.5"; console.log(typeof kleur.red);';
  const right = "sha512-o+NO+8WrRiQEE4/7nwRJhN1HWpVmJm511pBHUxPLtp0BUISzlBplORYSmTclCnJvQq2tKu/sgl3xVpkc7ZWuQQ==";
  const lock = (integrity) => ({ version: "5", specifiers: { "npm:kleur@4.1.5": "4.1.5" }, npm: { "kleur@4.1.5": { integrity } } });
  const good = await undeno(project({ "main.ts": main, "deno.json": {}, "deno.lock": lock(right) }), "run", "-A", "--frozen", "main.ts");
  assert.equal(good.out, "function\n", good.err);
  const bad = project({ "main.ts": main, "deno.json": {}, "deno.lock": lock("sha512-AAAA") });
  for (let i = 0; i < 2; i++) { // the second time too: nothing bad may stay in the cache
    const result = await undeno(bad, "run", "-A", "main.ts");
    assert.equal(result.out, "");
    assert.match(result.err, /npm:kleur@4\.1\.5 does not match deno\.lock/);
  }
});

test("workspace members use the import map and lock file of the root", async () => {
  const dir = project({
    "deno.json": { workspace: ["./api"], imports: { greet: "jsr:@me/greet@1", "#shared/": "./shared/" } },
    "deno.lock": { version: "5", specifiers: { "jsr:@me/greet@1": "1.0.0" } },
    "shared/x.ts": 'export const x: string = "shared";',
    "api/deno.json": { imports: { "#own": "./own.ts" } },
    "api/own.ts": 'export const own = "own";',
    "api/main.ts": 'import { hello } from "greet"; import { x } from "#shared/x.ts"; import { own } from "#own"; console.log(hello(), x, own);',
  });
  const result = await undeno(path.join(dir, "api"), "run", "-A", "main.ts");
  assert.equal(result.out, "older shared own\n", result.err);
});

test("a task of the workspace root runs in the root", async () => {
  const dir = project({
    "deno.json": { workspace: ["./api"], tasks: { where: "deno run -A where.ts", both: "echo root" } },
    "where.ts": 'console.log("root");',
    "api/deno.json": { tasks: { both: "echo member" } },
  });
  assert.equal((await undeno(path.join(dir, "api"), "task", "where")).out, "root\n");
  assert.equal((await undeno(path.join(dir, "api"), "task", "both")).out.trim(), "member");
});

test("npm packages installed under another name are checked too", async () => {
  const main = 'import "npm:glob@10.4.5"; console.log("ran");';
  const free = project({ "main.ts": main, "deno.json": {} });
  assert.equal((await undeno(free, "run", "-A", "main.ts")).out, "ran\n");
  // The lock file is made from what npm installed, with real package names, as Deno writes it.
  const home = fs.readdirSync(path.join(cache, "npm")).map((d) => path.join(cache, "npm", d, "node_modules", ".package-lock.json"))
    .find((f) => fs.existsSync(f) && fs.readFileSync(f, "utf8").includes("string-width-cjs"));
  const npm = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(home, "utf8")).packages).map(([folder, p]) =>
    [`${p.name ?? folder.split("node_modules/").at(-1)}@${p.version}`, { integrity: p.integrity }]));
  const lock = { version: "5", specifiers: { "npm:glob@10.4.5": "10.4.5" }, npm };
  const good = await undeno(project({ "main.ts": main, "deno.json": {}, "deno.lock": lock }), "run", "-A", "--frozen", "main.ts");
  assert.equal(good.out, "ran\n", good.err);
  const aliased = Object.keys(npm).find((id) => id.startsWith("wrap-ansi@7"));
  const bad = { ...lock, npm: { ...npm, [aliased]: { integrity: "sha512-AAAA" } } };
  assert.match((await undeno(project({ "main.ts": main, "deno.json": {}, "deno.lock": bad }), "run", "-A", "main.ts")).err, /wrap-ansi@7\S* does not match/);
});

test("a test cannot end the run as if it passed", async () => {
  const dir = project({ "a_test.tsx": 'Deno.test("leaves", () => { Deno.exit(0); });' });
  const result = await undeno(dir, "test", "-A");
  assert.equal(result.code, 1);
  assert.match(result.out, /attempted to exit with exit code: 0/);
});

test("plain http is refused", async () => {
  const dir = project({ "main.ts": 'import "http://example.com/a.ts";' });
  assert.match((await undeno(dir, "run", "-A", "main.ts")).err, /only imports over https/);
});

test("tasks run deno commands through undeno", async () => {
  const dir = project({
    "deno.json": { tasks: {
      hello: "deno run -A main.ts from-task",
      all: { command: "echo last", dependencies: ["hello"] },
      bad: "exit 4",
    } },
    "main.ts": "console.log(Deno.args[0], Deno.args[1] ?? '-');",
    "sub/x.txt": "",
  });
  assert.equal((await undeno(path.join(dir, "sub"), "task", "hello", "it's")).out, "from-task it's\n");
  assert.equal((await undeno(dir, "task", "all")).out.replace("\r", ""), "from-task -\nlast\n");
  assert.equal((await undeno(dir, "task", "bad")).code, 4);
  assert.match((await undeno(dir, "task")).out, /- hello\n    deno run/);
  assert.match((await undeno(dir, "task", "nope")).err, /Task not found: nope/);
});

test("Deno.test", async () => {
  const dir = project({
    "a_test.ts": `
      Deno.test("passes", () => {});
      Deno.test({ name: "ignored", ignore: true, fn() { throw new Error("must not run"); } });
      Deno.test(async function steps(t) {
        const ok = await t.step("inner", () => {});
        if (!ok || t.name !== "steps") throw new Error("wrong step result");
      });`,
    "b.test.ts": 'Deno.test("fails", () => { throw new Error("on purpose"); });',
    "node_modules/x/c_test.ts": 'Deno.test("package test", () => { throw new Error("must not run"); });',
  });
  const good = await undeno(dir, "test", "-A", "a_test.ts");
  assert.equal(good.code, 0, good.out + good.err);
  const all = await undeno(dir, "test", "-A");
  assert.equal(all.code, 1);
  assert.match(all.out, /on purpose/);
  assert.doesNotMatch(all.out, /must not run/);
  const filtered = await undeno(dir, "test", "-A", "--filter", "passes");
  assert.equal(filtered.code, 0, filtered.out);
});

test("serve", async () => {
  const dir = project({ "app.ts": `export default { fetch: (r: Request) => new Response(new URL(r.url).pathname), onListen(a: Deno.NetAddr) {
    fetch("http://127.0.0.1:" + a.port + "/x").then((r) => r.text()).then((t) => { console.log(t); Deno.exit(); });
  } };` });
  const result = await undeno(dir, "serve", "-A", "--port", "0", "--host", "127.0.0.1", "app.ts");
  assert.equal(result.out, "/x\n", result.err);
});

test("permissions: says that they are not enforced", async () => {
  const dir = project({ "main.ts": "" });
  assert.match((await undeno(dir, "run", "--allow-read=.", "main.ts")).err, /permissions are not enforced/);
  assert.equal((await undeno(dir, "run", "-A", "main.ts")).err, "");
});

test("clear messages", async () => {
  const dir = project({ "main.ts": "Deno.upgradeWebSocket(new Request('http://x'));" });
  assert.match((await undeno(dir, "run", "-A", "main.ts")).err, /Deno\.upgradeWebSocket does not work in undeno yet/);
  assert.match((await undeno(dir, "run", "--nonsense", "main.ts")).err, /does not know the option --nonsense/);
  assert.match((await undeno(dir, "run", "missing.ts")).err, /file not found: missing\.ts/);
  assert.match((await undeno(dir, "fmt")).err, /has no "fmt"/);
});

test("errors point at the right line", async () => {
  const dir = project({ "main.ts": 'interface A {\n  a: number;\n}\nenum B { C }\nthrow new Error("here" + B.C);\n' });
  assert.match((await undeno(dir, "run", "-A", "main.ts")).err, /main\.ts:5/);
});
