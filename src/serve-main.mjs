// `undeno serve main.ts`: serves the module's default export.
const { default: app } = await import(process.env.UNDENO_MAIN);
if (typeof app?.fetch !== "function") {
  console.error('undeno serve needs "export default { fetch(request) { ... } }"');
  process.exit(1);
}
const port = process.env.UNDENO_SERVE_PORT;
const hostname = process.env.UNDENO_SERVE_HOST;
Deno.serve({ ...(port && { port: Number(port) }), ...(hostname && { hostname }), onListen: app.onListen }, (req, info) => app.fetch(req, info));
