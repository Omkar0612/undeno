import { fails, show } from "./_show.ts";
let port = 0;
const server = Deno.serve({
  port: 0,
  hostname: "127.0.0.1",
  onListen: (addr) => { port = addr.port; show("listen", [addr.transport, addr.hostname, addr.port > 0]); },
  onError: (e) => new Response(`caught ${(e as Error).message}`, { status: 418 }),
}, async (req, info) => {
  const url = new URL(req.url);
  switch (url.pathname) {
    case "/echo": return new Response(await req.text(), { headers: { "x-method": req.method } });
    case "/json": return Response.json({ got: (await req.json()).n + 1 });
    case "/cookies": {
      const headers = new Headers();
      headers.append("set-cookie", "a=1");
      headers.append("set-cookie", "b=2");
      return new Response(null, { status: 204, headers });
    }
    case "/stream": return new Response(ReadableStream.from(["one ", "two"]).pipeThrough(new TextEncoderStream()));
    case "/info": return new Response(`${(info.remoteAddr as Deno.NetAddr).transport} ${(info.remoteAddr as Deno.NetAddr).hostname} ${url.search} ${req.headers.get("x-a")} ${url.port === String(port)}`);
    case "/redirect": return Response.redirect(`http://127.0.0.1:${port}/echo`, 302);
    case "/throw": throw new Error("oops");
    case "/wrong": return "text" as any;
    case "/body-in-get": return new Response(String(req.body));
    default: return new Response("not found", { status: 404, statusText: "Nope" });
  }
});
const at = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, init);
let r = await at("/echo", { method: "PUT", body: "hé" });
show("echo", [r.status, r.headers.get("x-method"), r.headers.get("content-type"), await r.text()]);
show("json", await (await at("/json", { method: "POST", body: '{"n":1}' })).json());
r = await at("/cookies");
show("cookies", [r.status, r.headers.getSetCookie()]);
show("stream", await (await at("/stream")).text());
show("info", await (await at("/info?q=1", { headers: { "x-a": "b" } })).text());
r = await at("/redirect", { redirect: "manual" });
show("redirect", [r.status, r.headers.get("location")!.endsWith("/echo"), await r.text()]);
r = await at("/throw");
show("throw", [r.status, await r.text()]);
r = await at("/wrong");
show("wrong", r.status);
await r.body?.cancel();
r = await at("/nothing");
show("404", [r.status, await r.text()]);
r = await at("/echo", { method: "HEAD" });
show("head", [r.status, await r.text()]);
show("get body", await (await at("/body-in-get")).text());
show("addr", server.addr.port === port);
await fails("port in use", async () => {
  const second = Deno.serve({ port, hostname: "127.0.0.1", onListen() {} }, () => new Response());
  await second.finished;
});
await server.shutdown();
await server.finished;
const stop = new AbortController();
const other = Deno.serve({ port: 0, hostname: "127.0.0.1", signal: stop.signal, onListen() {}, handler: () => new Response("x") });
stop.abort();
await other.finished;
await fails("no handler", () => Deno.serve({} as any));
console.log("done");
