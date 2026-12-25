import { show } from "./_show.ts";
const schedules: any[] = [
  "* * * * *", "0 11 * * 1", "0 0 1,15 JAN-MAR mon", "*/5 9-17 * * 2-6", "5/10 * * * *", "0 0 * * 7",
  "0 0 * * 0", "60 * * * *", "* * * *", "* * * * * *", "*/0 * * * *", "@daily", "", "5-1 * * * *", "a * * * *", "0 24 * * *", "0 0 0 * *", "0 0 * 13 *",
  { minute: 5 }, { hour: { every: 6 } }, { minute: { exact: [1, 2] } }, { hour: { start: 1, end: 5, every: 2 } }, { hour: { start: 3 } }, { dayOfWeek: 0 },
];
for (const [i, schedule] of schedules.entries()) {
  const stop = new AbortController();
  let answer = "accepted";
  try {
    const job = Deno.cron(`job ${i}`, schedule, { signal: stop.signal }, () => {});
    await Promise.race([job, new Promise((r) => setTimeout(r, 10))]);
  } catch (e) {
    answer = `${(e as Error).name}: ${(e as Error).message}`;
  }
  show(JSON.stringify(schedule), answer);
  stop.abort();
}
Deno.exit(0);
