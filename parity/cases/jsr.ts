// Needs the internet: JSR packages and a plain https import.
import { assertEquals } from "@std/assert";
import { equal } from "@std/assert/equal";
import { basename } from "jsr:@std/path@1/posix/basename";
import { delay } from "https://deno.land/std@0.224.0/async/delay.ts";
import { show } from "./_show.ts";
assertEquals(1, 1);
show("jsr", [equal({ a: 1 }, { a: 1 }), basename("/a/b.txt")]);
try {
  assertEquals({ a: 1 }, { a: 2 });
} catch (e) {
  show("assertion", (e as Error).name);
}
show("https", await delay(1));
