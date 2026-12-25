// Runs the tests of real, unchanged Deno projects on Deno and on undeno, and compares how many pass.
// Fails when undeno passes fewer than Deno does, up to "atLeast" in projects.json. This runs other people's code: use it in CI.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const projects = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "projects.json"), "utf8"));
const undeno = path.join(import.meta.dirname, "..", "bin", "undeno.mjs");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "projects-"));
const names = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "TELEGRAM_BOT_TOKEN", "TELEGRAM_WEBHOOK_SECRET", "GEMINI_API_KEY", "REPORT_TOKEN"];
const env = { ...process.env, NO_COLOR: "1", ...Object.fromEntries(names.map((n) => [n, "http://localhost/test"])) };
delete env.GITHUB_TOKEN;

const run = (command, args, cwd) => {
  const { stdout, stderr } = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 120000, killSignal: "SIGKILL", maxBuffer: 1 << 28 });
  return stdout + stderr;
};
let failed = false;
console.log("| Project | Deno: passed / failed | undeno: passed / failed |\n|---|---|---|");
const details = [];
for (const { repo, commit, cwd = ".", atLeast } of projects) {
  const dir = path.join(root, repo.replace("/", "-"));
  run("git", ["clone", "-q", `https://github.com/${repo}`, dir], root);
  run("git", ["checkout", "-q", commit], dir);
  const flags = ["test", "-A", "--no-check", "--unstable-kv", "--unstable-cron"];
  const real = run("deno", flags, path.join(dir, cwd));
  run("git", ["checkout", "-q", "--force", commit], dir);
  const ours = run(process.execPath, [undeno, ...flags], path.join(dir, cwd));
  const deno = /(\d+) passed.*?\| (\d+) failed/.exec(real) ?? [0, "?", "?"];
  const top = (mark) => ours.match(new RegExp(`^${mark} (?!failing tests)`, "gm"))?.length ?? 0;
  const pass = top("✔");
  const fail = ours.split(/^✖ failing tests/m)[0].match(/^✖ /gm)?.length ?? 0;
  // Some of these tests use the internet. When they fail in Deno as well, undeno is not to blame.
  const expected = Math.min(atLeast, Number(deno[1]));
  if (pass < expected) failed = true;
  console.log(`| ${repo} | ${deno[1]} / ${deno[2]} | ${pass} / ${fail}${pass < expected ? ` (expected ${expected})` : ""} |`);
  if (String(pass) !== deno[1]) details.push(`\n### ${repo}: undeno\n` + ours.slice(-3500) + `\n--- Deno\n` + real.slice(-700));
}
console.log(details.join("\n"));
process.exit(failed ? 1 : 0);
