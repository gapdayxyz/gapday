// NYSE calendar in America/New_York time, and the "gap cycles" the game runs on.
// A cycle is the gap between the close of trading day D and the open of the next trading day N,
// when at least one non-trading day sits between them (weekends and holidays). Its id is N.
import { config } from "./config.mjs";

const TZ = "America/New_York";
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// Full closures and 13:00 early closes. Extend with EXTRA_HOLIDAYS / EXTRA_HALF_DAYS (YYYY-MM-DD, comma separated).
export const HOLIDAYS = new Set([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19", "2026-07-03",
  "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05",
  "2027-09-06", "2027-11-25", "2027-12-24",
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19", "2028-07-04",
  "2028-09-04", "2028-11-23", "2028-12-25",
  ...config.extraHolidays,
]);
export const HALF_DAYS = new Set(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24", ...config.extraHalfDays]);
// Past the table the calendar still knows weekends but not holidays; warn once so someone extends it.
if (new Date().getUTCFullYear() > 2028) console.warn("calendar.mjs: NYSE holiday table ends in 2028, add the new year");

const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, hourCycle: "h23", weekday: "short",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

export function etParts(ms) {
  const o = {};
  for (const p of fmt.formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour, mm: +o.minute, ss: +o.second, dow: DOW.indexOf(o.weekday) };
}

const pad = (n) => String(n).padStart(2, "0");
export const etDate = (ms) => { const p = etParts(ms); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; };

// Wall-clock time in New York -> epoch ms (handles DST).
export function etToMs(ds, hh, mm = 0) {
  const [y, m, d] = ds.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wall;
  for (let i = 0; i < 3; i++) {
    const p = etParts(guess);
    const next = wall - (Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - guess);
    if (next === guess) break;
    guess = next;
  }
  return guess;
}

export function addDays(ds, n) {
  const [y, m, d] = ds.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const dowOf = (ds) => new Date(ds + "T12:00:00Z").getUTCDay();

export const isTradingDay = (ds) => { const w = dowOf(ds); return w >= 1 && w <= 5 && !HOLIDAYS.has(ds); };
export const openMs = (ds) => etToMs(ds, 9, 30);
export const closeMs = (ds) => etToMs(ds, HALF_DAYS.has(ds) ? 13 : 16);

export function nextTradingDay(ds) { let d = addDays(ds, 1); while (!isTradingDay(d)) d = addDays(d, 1); return d; }
export function prevTradingDay(ds) { let d = addDays(ds, -1); while (!isTradingDay(d)) d = addDays(d, -1); return d; }

function makeCycle(D, N) {
  return {
    id: N,
    closeDay: D,
    close: closeMs(D),
    lock: etToMs(addDays(N, -1), 20, 0), // predictions lock 20:00 ET the evening before the open
    open: openMs(N),
    kind: dowOf(D) === 5 && dowOf(N) === 1 ? "weekend" : "holiday",
    halfDayClose: HALF_DAYS.has(D),
  };
}

// The cycle whose open day is `id`, or null when `id` is not the open after a gap.
export function cycleById(id) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(id) || !isTradingDay(id)) return null;
  const D = prevTradingDay(id);
  return addDays(D, 1) === id ? null : makeCycle(D, id);
}

export function cyclesAround(now, back = 21, ahead = 21) {
  const out = [];
  for (let d = etDate(now - back * 864e5), end = etDate(now + ahead * 864e5); d <= end; d = addDays(d, 1)) {
    if (!isTradingDay(d)) continue;
    const N = nextTradingDay(d);
    if (addDays(d, 1) !== N) out.push(makeCycle(d, N));
  }
  return out;
}

// phase: "trading" (markets open, next gap ahead), "weekend" (gap live, predictions open), "locked" (until the open).
export function status(now) {
  const cs = cyclesAround(now);
  const cycle = cs.find((c) => c.open > now);
  const previous = [...cs].reverse().find((c) => c.open <= now) || null;
  let phase, next;
  if (now < cycle.close) { phase = "trading"; next = cycle.close; }
  else if (now < cycle.lock) { phase = "weekend"; next = cycle.lock; }
  else { phase = "locked"; next = cycle.open; }
  return { phase, now, nextEventAt: next, secondsToNext: Math.max(0, Math.round((next - now) / 1000)), cycle, previous };
}
