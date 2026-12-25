// Runs every program in parity/cases with real Deno and with undeno. Both must print the same and exit the same.
// Usage: node parity/run.mjs [name ...]     DENO=/path/to/deno to choose the Deno.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = import.meta.dirname;
const deno = process.env.DENO ?? "deno";
const flags = ["run", "-A", "--quiet", "--unstable-kv", "--unstable-cron"];
const wanted = process.argv.slice(2);
const cases = fs.readdirSync(path.join(here, "cases")).filter((f) => /\.tsx?$/.test(f) && !f.startsWith("_"))
  .filter((f) => !wanted.length || wanted.includes(f.replace(/\.tsx?$/, "")));

function run(command, args) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "parity-"));
  const { stdout, stderr, status, error } = spawnSync(command, args, {
    cwd: fs.realpathSync(cwd),
    encoding: "utf8",
    timeout: 120000,
    input: "first line\nsecond line\n",
    env: { ...process.env, NO_COLOR: "1", PARITY: "yes" },
  });
  if (error) throw error;
  return { stdout, stderr, status };
}

let failed = 0;
for (const name of cases) {
  const file = path.join(here, "cases", name);
  const args = [...flags, file, "one", "--two=2"];
  const expected = run(deno, args);
  const actual = run(process.execPath, [path.join(here, "..", "bin", "undeno.mjs"), ...args]);
  // Two programs that both crash are not the same. A case that ends with another code says so in a comment.
  const wanted = Number(/^\/\/ exit code (\d+)/m.exec(fs.readFileSync(file, "utf8"))?.[1] ?? 0);
  if (expected.status !== wanted) console.log(`Deno ended ${name} with ${expected.status}, not ${wanted}`);
  const same = expected.stdout === actual.stdout && expected.status === wanted && actual.status === wanted;
  console.log(`${same ? "same     " : "DIFFERENT"} ${name}`);
  if (same) continue;
  failed++;
  const [a, b] = [expected, actual].map((r) => r.stdout.split("\n"));
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) console.log(`  line ${i + 1}\n    Deno:   ${a[i]}\n    undeno: ${b[i]}`);
  }
  if (expected.status !== actual.status) console.log(`  exit code: Deno ${expected.status}, undeno ${actual.status}`);
  if (expected.stderr) console.log("  Deno stderr:   " + expected.stderr.trim().split("\n").slice(0, 6).join("\n    "));
  if (actual.stderr) console.log("  undeno stderr: " + actual.stderr.trim().split("\n").slice(0, 12).join("\n    "));
}
console.log(`${cases.length - failed} of ${cases.length} the same`);
process.exit(failed ? 1 : 0);
