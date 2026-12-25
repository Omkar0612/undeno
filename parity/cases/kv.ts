import { fails, show } from "./_show.ts";
const kv = await Deno.openKv(":memory:");
show("missing", await kv.get(["x"]));
const first = await kv.set(["x"], { a: [1, "two", new Date(0)], big: 12n, u: undefined });
show("set", [first.ok, first.versionstamp.length]);
const got = await kv.get<any>(["x"]);
show("get", [got.key, got.value, got.versionstamp === first.versionstamp]);
show("types", [got.value.a[2] instanceof Date, typeof got.value.big]);
const keys: Deno.KvKey[] = [
  ["k", true], ["k", false], ["k", 5n], ["k", -5n], ["k", 300n], ["k", -300n], ["k", 0n], ["k", 1], ["k", -1], ["k", 0], ["k", 1.5], ["k", -1.5], ["k", Infinity],
  ["k", "b"], ["k", "a"], ["k", "a\u0000b"], ["k", "aa"], ["k", "é"], ["k", ""], ["k", new Uint8Array([0])], ["k", new Uint8Array([0, 0])], ["k", new Uint8Array([1])],
  ["k", "a", 1], ["k", "a", "z"], ["k"], ["l"], ["j", "z"],
];
for (const key of keys) await kv.set(key, "v");
const list = async (selector: Deno.KvListSelector, options?: Deno.KvListOptions) => {
  const out = [];
  for await (const entry of kv.list(selector, options)) out.push(entry.key);
  return out;
};
show("order", await list({ prefix: ["k"] }));
show("prefix a", await list({ prefix: ["k", "a"] }));
show("reverse", await list({ prefix: ["k"] }, { reverse: true, limit: 4 }));
show("range", await list({ start: ["k", "a"], end: ["k", "b"] }));
show("prefix start", await list({ prefix: ["k"], start: ["k", "aa"] }));
show("prefix end", await list({ prefix: ["k"], end: ["k", "aa"] }));
show("all", (await list({ prefix: [] })).length);
const page = kv.list({ prefix: ["k"] }, { limit: 3 });
for await (const _ of page);
show("next page", await list({ prefix: ["k"] }, { limit: 2, cursor: page.cursor }));
const back = kv.list({ prefix: ["k"] }, { limit: 3, reverse: true });
for await (const _ of back);
show("next page reversed", await list({ prefix: ["k"] }, { limit: 2, cursor: back.cursor, reverse: true }));
show("check fails", await kv.atomic().check({ key: ["x"], versionstamp: null }).set(["x"], 2).commit());
show("check passes", (await kv.atomic().check(got).set(["x"], 2).delete(["l"]).commit()).ok);
show("many", (await kv.getMany([["x"], ["l"]])).map((e) => e.value));
await kv.atomic().sum(["n"], 5n).commit();
await kv.atomic().sum(["n"], 7n).max(["m"], 3n).min(["m"], 1n).commit();
show("sum", [(await kv.get<Deno.KvU64>(["n"])).value!.value, (await kv.get<Deno.KvU64>(["m"])).value!.value]);
show("u64", (await kv.get(["n"])).value instanceof Deno.KvU64);
await fails("sum on other", () => kv.atomic().sum(["x"], 1n).commit());
await kv.set(["soon"], 1, { expireIn: 1 });
await kv.set(["later"], 1, { expireIn: 60000 });
show("later", (await kv.get(["later"])).value);
await fails("empty key", () => kv.set([], 1));
await fails("object in key", () => kv.set([{} as any], 1));
await fails("too large", () => kv.set(["big"], new Uint8Array(70000)));
await fails("negative u64", () => new Deno.KvU64(-1n));
await fails("start after end", async () => { for await (const _ of kv.list({ start: ["b"], end: ["a"] })); });
kv.close();
const disk = await Deno.openKv("./data.sqlite");
await disk.set(["kept"], 1);
disk.close();
const again = await Deno.openKv("./data.sqlite");
show("kept", (await again.get(["kept"])).value);
again.close();
