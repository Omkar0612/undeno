// exit code 3
import { fails, show } from "./_show.ts";
enum Color { Red, Green = 5 }
namespace Space { export const inside = 1; }
show("enum", [Color.Red, Color.Green, Color[5], Space.inside]);
show("main", [import.meta.main, Deno.mainModule === import.meta.url, typeof import.meta.dirname, import.meta.filename === new URL(import.meta.url).pathname]);
show("args", Deno.args);
show("env", [Deno.env.get("PARITY"), Deno.env.get("NOPE"), Deno.env.has("PARITY"), Deno.env.has("NOPE")]);
Deno.env.set("NEW", "1");
show("env set", Deno.env.toObject().NEW);
Deno.env.delete("NEW");
show("env delete", Deno.env.get("NEW"));
show("build", [Deno.build.os, Deno.build.arch, Deno.build.vendor, Deno.build.standalone, Deno.build.target]);
show("noColor", Deno.noColor);
show("version", Object.keys(Deno.version).sort());
show("ids", [typeof Deno.pid, typeof Deno.ppid, Deno.uid(), Deno.gid()]);
const before = Deno.cwd();
Deno.mkdirSync("inner");
Deno.chdir("inner");
show("chdir", Deno.cwd() === before + "/inner");
await fails("chdir missing", () => Deno.chdir("nope"));
show("permissions", (await Deno.permissions.query({ name: "net" })).state);
show("host", [Deno.hostname().length > 0, Deno.osUptime() > 0, Deno.loadavg().length, Object.keys(Deno.memoryUsage()).sort()]);
show("memory", Deno.systemMemoryInfo().total > 0);
show("inspect", Deno.inspect({ a: 1, b: [1, 2] }));
show("atob", atob(btoa("x")));
show("error names", Object.keys(Deno.errors).sort());
await fails("kill missing", () => Deno.kill(99999999, "SIGTERM"));
const seen: string[] = [];
const onSignal = () => { seen.push("SIGUSR2"); };
Deno.addSignalListener("SIGUSR2", onSignal);
Deno.kill(Deno.pid, "SIGUSR2");
await new Promise((r) => setTimeout(r, 200));
Deno.removeSignalListener("SIGUSR2", onSignal);
show("signal", seen);
Deno.exitCode = 3;
