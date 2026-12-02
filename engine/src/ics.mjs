// Calendar feed (iCalendar, RFC 5545) for the weekend game: one event while calls are open (close → lock,
// with a reminder at the start and one hour before the lock) and one at the open for the verdict.
// Subscribed as webcal:// it stays current every weekend; calendar apps show it in each visitor's own time zone.
import { cyclesAround, status } from "./calendar.mjs";

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
// lines longer than 75 octets are folded with CRLF + space
const fold = (line) => { const out = []; let rest = line; while (Buffer.byteLength(rest) > 74) { let n = 74; while (Buffer.byteLength(rest.slice(0, n)) > 74) n--; out.push(rest.slice(0, n)); rest = " " + rest.slice(n); } out.push(rest); return out.join("\r\n"); };

function events(c, site, now) {
  const url = site || "https://gapday.xyz";
  return [
    { uid: `calls-${c.id}@gapday`, start: c.close, end: c.lock, title: "GAPDAY: Call Monday is open",
      body: `Wall Street just closed. Stock tokens keep trading on Robinhood Chain all weekend.\nMake your call on the open before the lock. Points only, no money.\n${url}/#call`,
      alarms: [["-PT0M", "START"], ["-PT1H", "END"]] },
    { uid: `verdict-${c.id}@gapday`, start: c.open, end: c.open + 30 * 60_000, title: "GAPDAY: the verdict is in",
      body: `The market opened. See how the chain and every player called it.\n${url}/#verdict`, alarms: [["-PT0M", "START"]] },
  ].map((e) => [
    "BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(e.start)}`, `DTEND:${stamp(e.end)}`,
    `SUMMARY:${esc(e.title)}`, `DESCRIPTION:${esc(e.body)}`, `URL:${url}`, "TRANSP:TRANSPARENT",
    ...e.alarms.flatMap(([t, rel]) => ["BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(e.title)}`, rel === "END" ? `TRIGGER;RELATED=END:${t}` : `TRIGGER:${t}`, "END:VALARM"]),
    "END:VEVENT",
  ]);
}

/** once = only the coming (or current) gap; otherwise the next ~10 weeks for a subscription. */
export function calendarFeed({ site = "", once = false, now = Date.now() } = {}) {
  const cur = status(now).cycle;
  const list = once ? [cur] : cyclesAround(now, 0, 70).filter((c) => c.open > now);
  if (!list.some((c) => c.id === cur.id) && cur.open > now) list.unshift(cur);
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//GAPDAY//Weekend gap game//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:GAPDAY", "X-WR-CALDESC:When Call Monday opens and when the verdict lands", "REFRESH-INTERVAL;VALUE=DURATION:PT12H", "X-PUBLISHED-TTL:PT12H",
    ...list.flatMap((c) => events(c, site, now)).flat(),
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}
