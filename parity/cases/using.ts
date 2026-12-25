// Node learned "using" in version 24. Before that, undeno compiles it.
import { show } from "./_show.ts";
{
  using file = await Deno.create("f.txt");
  file.writeSync(new TextEncoder().encode("x"));
}
show("file closed", Deno.readTextFileSync("f.txt"));
{
  using kv = await Deno.openKv(":memory:");
  await kv.set(["a"], 1);
}
{
  await using server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, () => new Response("hi"));
  show("served", await (await fetch(`http://127.0.0.1:${server.addr.port}`)).text());
}
{
  await using child = new Deno.Command("sleep", { args: ["20"] }).spawn();
  show("pid", child.pid > 0);
}
console.log("done");
