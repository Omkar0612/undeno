// Installs npm: packages into a cache folder that belongs to this project, never into the project itself.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { lockedVersion } from "./lock.mjs";
import { cacheDir, sha256 } from "./remote.mjs";

export function parseNpm(specifier) {
  const match = /^npm:\/?((?:@[^/@]+\/)?[^/@]+)(?:@([^/]+))?(\/.*)?$/.exec(specifier);
  if (!match) throw new Error(`undeno cannot read "${specifier}"`);
  return { name: match[1], version: match[2] ?? "", subpath: match[3] ?? "" };
}

export function npmHome(config) {
  return path.join(cacheDir, "npm", sha256(config.dir + JSON.stringify(config.lock)).slice(0, 16));
}

const split = (id) => [id.slice(0, id.lastIndexOf("@")), id.slice(id.lastIndexOf("@") + 1)];

/** Makes npm choose the versions in deno.lock for the packages that other packages ask for. */
function lockedTree(lock, direct) {
  const versions = {};
  for (const [name, version] of Object.keys(lock.npm).map(split)) (versions[name] ??= []).push(version);
  // ponytail: a package that is locked in two versions is left to npm. Its content is still checked below.
  return Object.fromEntries(Object.entries(versions).filter(([name, all]) => all.length === 1 && !(name in direct))
    .map(([name, [version]]) => [name, version]));
}

/** Compares everything npm installed with deno.lock before any of it runs. */
function checkIntegrity(home, lock) {
  if (!Object.keys(lock.npm).length && !lock.frozen) return;
  const { packages } = JSON.parse(fs.readFileSync(path.join(home, "node_modules", ".package-lock.json"), "utf8"));
  for (const [folder, { name, version, integrity }] of Object.entries(packages)) {
    // "name" is only there when a package is installed under another name.
    const id = `${name ?? folder.split("node_modules/").at(-1)}@${version}`;
    const problem = !lock.npm[id] ? lock.frozen && "is not in deno.lock" : integrity && lock.npm[id] !== integrity && "does not match deno.lock";
    if (problem) {
      fs.rmSync(home, { recursive: true, force: true });
      throw new Error(`npm:${id} ${problem}`);
    }
  }
}

/** A URL inside the folder where the package is installed, to resolve from. */
export function ensureNpm(specifier, config) {
  const home = npmHome(config);
  const read = (s) => {
    const { name, version } = parseNpm(s);
    return [name, lockedVersion(config.lock, `npm:${name}`, version) || version || "latest"];
  };
  const file = path.join(home, "package.json");
  const have = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).dependencies ?? {} : {};
  // Everything in the import map goes in together, so that packages share their peer dependencies.
  // ponytail: one version per package name. Give each version its own folder if a project needs two.
  const mapped = Object.values(config.imports ?? {})
    .filter((s) => typeof s === "string" && s.startsWith("npm:"))
    .map(read)
    .filter(([name]) => !(name in have));
  const need = Object.fromEntries([...mapped, ...[read(specifier)].filter(([name, version]) => have[name] !== version)]);
  if (Object.keys(need).length || !fs.existsSync(path.join(home, "node_modules"))) {
    fs.mkdirSync(home, { recursive: true });
    const dependencies = { ...have, ...need };
    fs.writeFileSync(file, JSON.stringify({ private: true, dependencies, overrides: lockedTree(config.lock, dependencies) }, null, 2));
    process.stderr.write(`undeno: installing ${Object.keys(need).join(", ")}\n`);
    try {
      // --force because Deno also carries on when peer dependencies disagree.
      // --ignore-scripts because Deno does not run install scripts either unless asked to.
      execFileSync("npm", ["install", "--force", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=silent"], {
        cwd: home,
        env: { ...process.env, NODE_OPTIONS: "" },
        stdio: ["ignore", "ignore", "inherit"],
        shell: process.platform === "win32",
      });
    } catch {
      fs.writeFileSync(file, JSON.stringify({ private: true, dependencies: have }, null, 2));
      throw new Error(`npm could not install ${Object.keys(need).join(", ")}`);
    }
    checkIntegrity(home, config.lock);
  }
  return pathToFileURL(path.join(home, "index.js")).href;
}
