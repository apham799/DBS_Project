import { chicagoParts } from "./chicago-time";

// When a golfer was at a place, for reports logged later ("yesterday",
// "Sunday"). Reports carry visited_at (when they were there) as well as
// created_at (when it was posted); a report's createdAt in the app is the
// visit. Days and times are Chicago time, like the places' hours.

export const VISIT_DAYS_BACK = 7; // the database refuses anything older

const DAY = 86400_000;
const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", month: "short", day: "numeric" });

// Today, yesterday, then the 5 days before: { key: "2026-11-29", label }.
export function visitDays(now: Date): { key: string; label: string }[] {
  return Array.from({ length: VISIT_DAYS_BACK }, (_, i) => {
    const d = new Date(now.getTime() - i * DAY);
    return { key: chicagoParts(d).dateKey, label: i === 0 ? "Today" : i === 1 ? "Yesterday" : dayLabel.format(d) };
  });
}

// "2026-11-29" + "17:30" in Chicago → the instant, as a Date. Works across
// daylight saving: guess as if UTC, then correct by Chicago's offset then.
export function chicagoInstant(dateKey: string, hhmm: string): Date {
  const [y, mo, d] = dateKey.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const wanted = Date.UTC(y, mo - 1, d, h, mi);
  let t = wanted;
  for (let i = 0; i < 2; i++) {
    const p = chicagoParts(new Date(t));
    const [py, pm, pd] = p.dateKey.split("-").map(Number);
    const seen = Date.UTC(py, pm - 1, pd, Math.floor(p.minutes / 60), p.minutes % 60);
    t += wanted - seen;
  }
  return new Date(t);
}

export type VisitCheck = { ok: true; at: Date } | { ok: false; error: string };

// A visit picked on the form: a day from visitDays() and a time ("HH:MM").
export function checkVisit(dateKey: string, hhmm: string, now: Date): VisitCheck {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return { ok: false, error: "Finish the time you were there: the hour, the minutes and AM or PM." };
  const at = chicagoInstant(dateKey, hhmm);
  if (at.getTime() > now.getTime() + 60_000) return { ok: false, error: "That time hasn't happened yet. Pick when you were there." };
  if (at.getTime() < now.getTime() - VISIT_DAYS_BACK * DAY) return { ok: false, error: "Reports can go back 7 days at most." };
  return { ok: true, at };
}

// "Posted Tue": shown next to a report posted well after the visit, so a
// Sunday visit logged on Tuesday reads as Sunday's, not as news.
export function postedLater(visitIso: string, postedIso: string | undefined): string | null {
  if (!postedIso) return null;
  const visit = new Date(visitIso);
  const posted = new Date(postedIso);
  if (posted.getTime() - visit.getTime() < 60 * 60_000) return null;
  const sameDay = chicagoParts(visit).dateKey === chicagoParts(posted).dateKey;
  return sameDay
    ? `posted ${new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit" }).format(posted)}`
    : `posted ${new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short" }).format(posted)}`;
}
