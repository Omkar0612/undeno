// A small `deno` program that starts undeno, so that tasks and scripts that call deno keep working.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cacheDir, sha256 } from "./remote.mjs";

const cli = fileURLToPath(new URL("../bin/undeno.mjs", import.meta.url));

export function denoShim() {
  const dir = path.join(cacheDir, "bin", sha256(process.execPath + cli).slice(0, 12));
  const windows = process.platform === "win32";
  const file = path.join(dir, windows ? "deno.cmd" : "deno");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(dir, { recursive: true });
    const quoted = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
    const partial = `${file}.${process.pid}`;
    fs.writeFileSync(partial, windows
      ? `@"${process.execPath}" "${cli}" %*\r\n`
      : `#!/bin/sh\nexec ${quoted(process.execPath)} ${quoted(cli)} "$@"\n`, { mode: 0o755 });
    fs.renameSync(partial, file);
  }
  return file;
}
