# Working on undeno

undeno runs Deno projects on Node.js. The rule for every decision: **do what real Deno does, and prove it.**

## Commands

```bash
npm ci
npm test                          # unit and command line tests, no internet needed
npm install --global deno@2.9.10  # the Deno that undeno is compared with
npm run parity                    # every program in parity/cases, on Deno and on undeno
node parity/run.mjs kv serve      # only these
```

`parity/cases/jsr.ts` needs the internet. Everything else runs offline once npm packages are cached.

## Where things are

| File | What it does |
|---|---|
| `bin/undeno.mjs` | Command line: `run`, `serve`, `task`, `test` |
| `src/register.mjs` | Node module hooks: resolves imports, removes types |
| `src/config.mjs`, `src/lock.mjs` | `deno.json` and its import map, `deno.lock` |
| `src/remote.mjs`, `src/download.mjs`, `src/npm.mjs` | `https:`, `jsr:` and `npm:` downloads |
| `src/deno.mjs` | Puts the `Deno` global together |
| `src/events.mjs` | `load`, `unload` and the other events on `globalThis` |
| `src/fs.mjs`, `serve.mjs`, `process.mjs`, `kv.mjs`, `cron.mjs`, `test.mjs` | One part of the API each |
| `parity/cases/*.ts` | Programs that must print the same on both. Files starting with `_` are helpers |

## Adding or fixing something

1. Write or extend a program in `parity/cases` that shows what Deno does. Print with `show()` and check errors with `fails()` from `_show.ts`. Do not print anything that changes between runs, such as ports, times or temporary paths. If the program ends with another code than 0, say so in a comment: `// exit code 3`.
2. Run it and see it differ.
3. Make it the same. Then run `npm test` and `npm run parity`.
4. If the README lists the feature as missing, update it.

## Rules

- Trust what Deno does over what its documentation says. They differ in places.
- When something is missing, throw `NotInUndeno`. Never return a wrong answer quietly.
- Plain JavaScript modules, no build step. `esbuild` is the only dependency. Use Node's own modules before adding another.
- Never weaken a check on downloaded code: `https:` only, `deno.lock` versions and hashes (npm too), JSR checksums, no npm install scripts.
- A comment starting with `ponytail:` marks a deliberate shortcut and says when to replace it.
