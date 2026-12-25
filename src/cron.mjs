// Deno.cron. Times are UTC. In Deno weekday 1 is Sunday and 7 is Saturday, unlike Unix cron, where 0 or 7 is Sunday.
const FIELDS = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12, names: ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"] },
  { min: 1, max: 7, names: ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] },
];
const invalid = () => new TypeError("Invalid cron schedule");

function parseField(text, { min, max, names = [] }) {
  const number = (s) => {
    const named = names.indexOf(s.toUpperCase());
    const n = named >= 0 ? named + min : /^\d+$/.test(s) ? Number(s) : NaN;
    if (!(n >= min && n <= max)) throw invalid();
    return n;
  };
  const values = new Set();
  for (const item of text.split(",")) {
    const [, range, step] = /^([^/]+)(?:\/(\d+))?$/.exec(item) ?? [];
    if (!range || step === "0") throw invalid();
    const [first, last] = range === "*" ? [min, max] : range.split("-").map(number);
    const end = last ?? (step ? max : first);
    // "FRI-MON" goes around the end of the week, as it does in Deno.
    const span = end >= first ? end - first : end - first + (max - min + 1);
    for (let n = 0; n <= span; n += Number(step ?? 1)) values.add((first - min + n) % (max - min + 1) + min);
  }
  return values;
}

function fieldFromObject(value) {
  if (value === undefined) return "*";
  if (typeof value === "number") return String(value);
  if (value.exact !== undefined) return [value.exact].flat().join(",");
  const { start, end, every } = value;
  const range = start === undefined && end === undefined ? "*" : `${start ?? 0}${end === undefined ? "" : `-${end}`}`;
  return every === undefined ? range : `${range}/${every}`;
}

export function parseSchedule(schedule) {
  const text = typeof schedule === "string"
    ? schedule
    : ["minute", "hour", "dayOfMonth", "month", "dayOfWeek"].map((f) => fieldFromObject(schedule[f])).join(" ");
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 5) throw invalid();
  const [minute, hour, day, month, weekday] = parts.map((part, i) => parseField(part, FIELDS[i]));
  const anyDay = parts[2] === "*";
  const anyWeekday = parts[4] === "*";
  return (date) => {
    if (!minute.has(date.getUTCMinutes()) || !hour.has(date.getUTCHours()) || !month.has(date.getUTCMonth() + 1)) return false;
    const onDay = day.has(date.getUTCDate());
    const onWeekday = weekday.has(date.getUTCDay() + 1);
    return anyDay || anyWeekday ? onDay && onWeekday : onDay || onWeekday;
  };
}

const jobs = new Set();
export function cron(name, schedule, second, third) {
  const handler = [second, third].find((x) => typeof x === "function");
  const { signal, backoffSchedule = [100, 1000, 5000, 30000, 60000] } = [second, third].find((x) => x && typeof x === "object") ?? {};
  if (!name) throw new TypeError("Cannot create cron job, a unique name is required: received 'undefined'");
  if (schedule === undefined || schedule === null) throw new TypeError("Cannot create cron job, a schedule is required: received 'undefined'");
  if (!handler) throw new TypeError("Cannot create cron job: a handler is required");
  if (jobs.has(name)) throw new TypeError("Cron with this name already exists");
  const matches = parseSchedule(schedule);
  jobs.add(name);
  return new Promise((done) => {
    let timer;
    let running = false;
    const run = async () => {
      for (const wait of [...backoffSchedule, null]) {
        try {
          return await handler();
        } catch (e) {
          console.error(`Exception in cron handler ${name}`, e);
          if (wait === null || signal?.aborted) return;
          await new Promise((r) => setTimeout(r, wait));
        }
      }
    };
    const wait = () => {
      const now = Date.now();
      const minute = Math.floor(now / 60000) * 60000 + 60000;
      timer = setTimeout(() => {
        // Timers can fire a little early. Then wait again instead of running twice.
        if (Date.now() >= minute && !running && matches(new Date(minute))) {
          running = true; // Deno does not start a job while the previous run is still going.
          run().finally(() => running = false);
        }
        wait();
      }, minute - now);
    };
    wait();
    const stop = () => {
      clearTimeout(timer);
      jobs.delete(name);
      done();
    };
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}
