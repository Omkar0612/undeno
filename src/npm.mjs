// Installs npm: packages into a cache folder that belongs to this project, never into the project itself.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cacheDir, sha256 } from "./remote.mjs";

export function parseNpm(specifier) {
  const match = /^npm:\/?((?:@[^/@]+\/)?[^/@]+)(?:@([^/]+))?(\/.*)?$/.exec(specifier);
  if (!match) throw new Error(`undeno cannot read "${specifier}"`);
  return { name: match[1], version: match[2] ?? "", subpath: match[3] ?? "" };
}

export function npmHome(config) {
  return path.join(cacheDir, "npm", sha256(config.dir).slice(0, 16));
}

/** A URL inside the folder where the package is installed, to resolve from. */
export function ensureNpm(specifier, config) {
  const home = npmHome(config);
  const read = (s) => {
    const { name, version } = parseNpm(s);
    const locked = config.lock.specifiers?.[`npm:${name}@${version || "*"}`]?.split("_")[0];
    return [name, locked || version || "latest"];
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
    fs.writeFileSync(file, JSON.stringify({ private: true, dependencies: { ...have, ...need } }, null, 2));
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
  }
  return pathToFileURL(path.join(home, "index.js")).href;
}
