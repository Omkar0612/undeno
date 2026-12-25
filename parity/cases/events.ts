import { show } from "./_show.ts";
let again = true;
globalThis.addEventListener("load", (e) => show("load", e.type));
globalThis.addEventListener("beforeunload", (e) => {
  show("beforeunload", again);
  if (again) {
    again = false;
    e.preventDefault();
    setTimeout(() => console.log("one more thing"), 1);
  }
});
globalThis.addEventListener("unload", (e) => show("unload", e.type));
globalThis.onunload = () => console.log("onunload");
globalThis.addEventListener("unhandledrejection", (e) => {
  show("unhandledrejection", (e.reason as Error).message);
  e.preventDefault();
});
globalThis.addEventListener("error", (e) => {
  show("error", (e as ErrorEvent).message);
  e.preventDefault();
});
const once = () => console.log("custom");
globalThis.addEventListener("custom", once);
globalThis.dispatchEvent(new Event("custom"));
globalThis.removeEventListener("custom", once);
globalThis.dispatchEvent(new Event("custom"));
setTimeout(() => { Promise.reject(new Error("rejected")); }, 5);
setTimeout(() => { throw new Error("thrown"); }, 10);
await new Promise((r) => setTimeout(r, 1));
console.log("end of the program");
