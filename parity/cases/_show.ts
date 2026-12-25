// Prints values in a form that does not depend on how console.log formats objects.
export function show(label: string, value: unknown) {
  console.log(label, JSON.stringify(value, (_, v) =>
    typeof v === "bigint" ? `${v}n` : v instanceof Uint8Array ? `bytes:${[...v]}` : v === undefined ? "undefined" : v));
}
export async function fails(label: string, run: () => unknown) {
  try {
    await run();
    console.log(label, "did not fail");
  } catch (e) {
    const error = e as Error;
    const known = Object.keys(Deno.errors).filter((k) => error instanceof (Deno.errors as any)[k]);
    console.log(label, error.name, known.join() || error.constructor.name);
  }
}
