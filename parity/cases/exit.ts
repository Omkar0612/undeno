// exit code 5
globalThis.addEventListener("unload", () => console.log("bye")); await Deno.stdout.write(new Uint8Array()); Deno.exit(5);
