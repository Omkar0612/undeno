// Deno.test on node:test.
import * as node from "node:test";

function read(args) {
  let definition = {};
  for (const arg of args) {
    if (typeof arg === "string") definition.name = arg;
    else if (typeof arg === "function") definition.fn = arg;
    else definition = { ...definition, ...arg };
  }
  definition.name ||= definition.fn?.name;
  if (!definition.name) throw new TypeError("The test name can't be empty");
  if (typeof definition.fn !== "function") throw new TypeError("Missing test function");
  return definition;
}

const context = (t, name, parent) => ({
  name,
  origin: process.env.UNDENO_MAIN,
  parent,
  async step(...args) {
    const { name: stepName, fn, ignore } = read(args);
    let ok = true;
    await t.test(stepName, { skip: ignore }, async (inner) => {
      try {
        await fn(context(inner, stepName, this));
      } catch (e) {
        ok = false;
        throw e;
      }
    });
    return ok && !ignore;
  },
});

const add = (extra) => (...args) => {
  const { name, fn, ignore, only } = { ...read(args), ...extra };
  node.test(name, { skip: !!ignore, only: !!only }, async (t) => {
    // As in Deno, a test cannot end the run with Deno.exit and so look as if it passed.
    const { exit } = globalThis.Deno;
    globalThis.Deno.exit = (code = 0) => { throw new Error(`Test case attempted to exit with exit code: ${code}`); };
    try {
      await fn(context(t, name));
    } finally {
      globalThis.Deno.exit = exit;
    }
  });
};

export const test = Object.assign(add({}), {
  ignore: add({ ignore: true }),
  only: add({ only: true }),
  beforeAll: (fn) => node.before(fn),
  afterAll: (fn) => node.after(fn),
  beforeEach: (fn) => node.beforeEach(fn),
  afterEach: (fn) => node.afterEach(fn),
});
