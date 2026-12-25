// Deno.serve on node:http.
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import { getSystemErrorName } from "node:util";
import { translate } from "./errors.mjs";

function toRequest(req, base, signal) {
  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (!req.rawHeaders[i].startsWith(":")) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
  }
  const hasBody = !["GET", "HEAD"].includes(req.method) &&
    (req.headers["transfer-encoding"] !== undefined || Number(req.headers["content-length"] ?? 0) > 0);
  const url = /^https?:/.test(req.url) ? req.url : base + req.url;
  return new Request(url, { method: req.method, headers, signal, ...(hasBody && { body: Readable.toWeb(req), duplex: "half" }) });
}

async function send(response, req, res) {
  const headers = {};
  for (const [name, value] of response.headers) if (name !== "set-cookie") headers[name] = value;
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  if (!headers.vary && response.headers.has("content-encoding")) headers.vary = "Accept-Encoding";
  res.writeHead(response.status, response.statusText || undefined, headers);
  if (!response.body || req.method === "HEAD") {
    await response.body?.cancel();
    return res.end();
  }
  const reader = response.body.getReader();
  res.once("close", () => reader.cancel().catch(() => {}));
  for (let part; !(part = await reader.read()).done;) {
    if (res.destroyed) return;
    if (!res.write(part.value)) await new Promise((next) => (res.once("drain", next), res.once("close", next)));
  }
  res.end();
}

export function serve(first, second) {
  const options = typeof first === "function" ? {} : first ?? {};
  const handler = typeof first === "function" ? first : second ?? options.handler;
  if (typeof handler !== "function") throw new TypeError("A handler function must be provided");
  const { cert, key, path, signal } = options;
  const hostname = options.hostname ?? "0.0.0.0";
  const port = options.port ?? Number(process.env.UNDENO_PORT ?? 8000);
  const scheme = cert && key ? "https" : "http";
  const onError = options.onError ?? ((e) => {
    console.error(e);
    return new Response("Internal Server Error", { status: 500 });
  });

  const server = (scheme === "https" ? https : http).createServer(cert && key ? { cert, key } : {}, async (req, res) => {
    const abort = new AbortController();
    const completed = Promise.withResolvers();
    completed.promise.catch(() => {});
    res.once("close", () => {
      if (res.writableFinished) return completed.resolve();
      const reason = new DOMException("The request has been cancelled.", "AbortError");
      abort.abort(reason);
      completed.reject(reason);
    });
    const { remoteAddress, remotePort } = req.socket;
    const remoteAddr = path
      ? { transport: "unix", path }
      : { transport: "tcp", hostname: remoteAddress?.replace(/^::ffff:/, ""), port: remotePort };
    try {
      let response;
      try {
        const request = toRequest(req, `${scheme}://${req.headers.host ?? `${hostname}:${port}`}`, abort.signal);
        response = await handler(request, { remoteAddr, completed: completed.promise });
        if (!(response instanceof Response)) {
          throw new TypeError("Return value from serve handler must be a response or a promise resolving to a response");
        }
        if (response.bodyUsed) throw new TypeError("The body of the Response returned from the serve handler has already been consumed");
      } catch (e) {
        response = await onError(e);
      }
      await send(response, req, res);
    } catch (e) {
      if (!abort.signal.aborted) console.error(e);
      res.destroy();
    }
  });

  const { promise: finished, resolve, reject } = Promise.withResolvers();
  let addr = path ? { transport: "unix", path } : { transport: "tcp", hostname, port };
  const shutdown = () => {
    server.close(() => resolve());
    server.closeIdleConnections();
    return finished;
  };
  const listening = () => {
    if (!path) addr = { transport: "tcp", hostname, port: server.address().port };
    if (options.onListen) return options.onListen(addr);
    const local = ["0.0.0.0", "::"].includes(hostname) ? ` (${scheme}://localhost:${addr.port}/)` : "";
    console.error(path ? `Listening on ${path}` : `Listening on ${scheme}://${hostname}:${addr.port}/${local}`);
  };
  // Deno knows the port as soon as serve() returns. Node only does when it is given a socket that is already bound,
  // and this undocumented function is the one way to get that. Without it the address arrives a moment later.
  const ip = hostname === "localhost" ? "127.0.0.1" : hostname;
  const socket = !path && net.isIP(ip) && net._createServerHandle?.(ip, port, net.isIP(ip), undefined, 0);
  if (typeof socket === "number") throw translate({ code: getSystemErrorName(socket) }, null);
  server.once("error", (e) => reject(translate(e, "listen", undefined)));
  if (socket) {
    server.listen(socket);
    if (!server.listening) {
      finished.catch(() => {});
      throw translate({ code: "EADDRINUSE" }, null); // Linux only notices at this point
    }
    listening();
  } else server.listen(path ? { path } : { port, host: hostname }, listening);
  const stop = () => {
    server.closeAllConnections();
    shutdown();
  };
  if (signal?.aborted) stop();
  else signal?.addEventListener("abort", stop, { once: true });
  return {
    get addr() {
      return server.address()?.port ? { ...addr, port: server.address().port } : addr;
    },
    finished,
    shutdown,
    ref: () => server.ref(),
    unref: () => server.unref(),
    [Symbol.asyncDispose]: shutdown,
  };
}
