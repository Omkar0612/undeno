# undeno

Run your Deno project on Node.js without rewriting it.

```console
$ npx github:Omkar0612/undeno run -A main.ts
Listening on http://0.0.0.0:8000/ (http://localhost:8000/)
```

The Deno team [joined Cloudflare](https://deno.com/blog/cloudflare) in October 2026. The Deno runtime gets fixes for one more year, and Deno Deploy shuts down around April 2027. undeno lets you move to Node first and change your code later, one file at a time, or never.

It needs Node.js 22.18 or later.

## What works

| Deno feature | In undeno |
|---|---|
| TypeScript, JSX, enums, decorators, `using` | Yes, no build step |
| `jsr:`, `npm:` and `https:` imports | Yes, downloaded on first use and checked against `deno.lock` |
| Import map, tasks, JSX settings and `workspace` in `deno.json` | Yes |
| `Deno.serve`, `Deno.Command`, `Deno.env`, files, signals, stdin and stdout | Yes |
| `Deno.openKv` | Yes, stored in SQLite. No queues or `watch` yet |
| `Deno.cron` | Yes |
| `Deno.test` with steps and hooks | Yes, through `node:test` |
| `load`, `unload` and the other global events | Yes |

## How to use it

```bash
npm install --save-dev github:Omkar0612/undeno

npx undeno run -A main.ts       # instead of: deno run -A main.ts
npx undeno task dev             # runs a task from deno.json
npx undeno test                 # runs *_test.ts and *.test.ts
npx undeno serve app.ts         # serves "export default { fetch }"
```

The first run can take a while, because it downloads what your project imports.

Tasks that call `deno` work too, because undeno puts itself in its place while a task runs. Your project files are not changed. Downloads go to a cache folder in your home folder.

## Read this before you switch

- **There is no sandbox.** undeno ignores `--allow-read`, `--allow-net` and the rest. The program can do whatever you can do, as with any Node program. undeno prints a warning unless you pass `-A`.
- **Existing KV data does not come along.** undeno's KV file is its own format. It cannot open a file Deno wrote or reach a database on Deno Deploy, so export that data while Deploy is still running.
- **`console.log` looks a little different.** Node formats objects its own way.
- **Not there yet:** `Deno.upgradeWebSocket`, `Deno.listen` and `Deno.connect`, `Deno.dlopen`, `Deno.bench`, KV queues and `watch`, web `Worker`, `localStorage`, importing text files, Fresh, import map `scopes`, and workspace members that import each other by name. Calling a missing function says so. [Pick one and add it](CONTRIBUTING.md).

## How it is tested

Every change runs the same programs on real Deno and on undeno, on Linux with Node 22, 24 and 26, and on macOS with Node 24 and 26. Their output and exit codes must match. The programs are in [`parity/cases`](parity/cases).

The tests of nine public Deno projects also run unchanged on both. Deno passes 352 of them and undeno 351. The one that differs runs `deno check`, which undeno does not have. The list is in [`parity/projects.json`](parity/projects.json).

The comparison has already caught things a rewrite by hand would miss:

- In `Deno.cron`, weekday `1` is **Sunday**. In normal cron it is Monday. A schedule copied to another scheduler can run a day off.
- KV sorts bigint keys **before** number keys. Deno's documentation says the opposite.

## Other ways to leave Deno

undeno keeps your code as it is. If you want it rewritten for Node, look at [deno-exit](https://github.com/atokim4/deno-exit). If you publish a library from Deno, [dnt](https://github.com/denoland/dnt) builds an npm package.

## Contributing

People and AI agents are both welcome. Most missing features are one function plus one small comparison program, so they make good first contributions. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

MIT licensed. Not affiliated with Deno, Cloudflare or Node.js.
