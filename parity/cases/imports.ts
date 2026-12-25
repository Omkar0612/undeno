import { show } from "./_show.ts";
import { Name, real, type Shape } from "./_types.ts";
// Store is only named in comments and in the path, so this import has to disappear.
import Store from "./_Store.ts";
import kleur from "npm:kleur@4.1.5";
import { join } from "node:path";
import data from "./_data.json" with { type: "json" };
import { mapped } from "#lib/mapped.ts";
show("npm", typeof kleur.red);
show("node", join("a", "b"));
show("json", data);
show("map", mapped);
show("dynamic", (await import("./_show.ts")).show === show);
show("resolve", new URL(import.meta.resolve("./x.ts")).pathname.endsWith("/cases/x.ts"));
const square: Shape = { side: real }, name: Name = "square";
show("types", [square, name]);
class Memory implements Store { get() { return 7; } }
show("implements", new Memory().get());
