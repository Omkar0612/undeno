// The events that Deno sends to globalThis: load, beforeunload, unload, unhandledrejection and error.
const target = new EventTarget();
const wanted = new Set();

for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"]) {
  globalThis[name] ??= (...args) => {
    if (name === "addEventListener") listen(args[0]);
    return target[name](...args);
  };
}

function send(type, fields = {}, options) {
  const event = Object.assign(new Event(type, options), fields);
  target.dispatchEvent(event);
  return event;
}

// Listening for these on the process changes what Node does with an error, so only when the program asks for it.
function listen(type) {
  if (wanted.has(type)) return;
  wanted.add(type);
  if (type === "unhandledrejection") {
    process.on("unhandledRejection", (reason, promise) => {
      if (!send(type, { reason, promise }, { cancelable: true }).defaultPrevented) fail(reason);
    });
  } else if (type === "error") {
    process.on("uncaughtException", (error) => {
      if (!send(type, { error, message: `Uncaught ${error}` }, { cancelable: true }).defaultPrevented) fail(error);
    });
  }
}
function fail(error) {
  console.error("Uncaught", error);
  process.exit(1);
}

for (const type of ["load", "beforeunload", "unload", "unhandledrejection", "error"]) {
  let handler = null;
  let added = false;
  Object.defineProperty(globalThis, `on${type}`, {
    configurable: true,
    get: () => handler,
    set(value) {
      handler = typeof value === "function" ? value : null;
      if (!added && handler) globalThis.addEventListener(type, (event) => handler?.(event));
      added ||= !!handler;
    },
  });
}

process.on("beforeExit", () => send("beforeunload", {}, { cancelable: true }));
process.on("exit", () => send("unload"));
globalThis[Symbol.for("undeno.loaded")] = () => send("load");
