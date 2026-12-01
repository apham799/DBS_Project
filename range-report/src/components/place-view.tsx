"use client";

import { Show } from "@clerk/nextjs";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { LiveDot } from "@/components/home";
import { AdminPanel } from "@/components/admin-panel";
import { FacilityMap } from "@/components/facility-map";
import { FollowButton } from "@/components/place-card";
import { ReportSourcePicker } from "@/components/place-filters";
import { RangeMenu } from "@/components/range-menu";
import { askToSignIn } from "@/components/sign-in-prompt";
import { AdminStar, AreaDetails, crowdWord, GuestTag, HoursBadge, VoteButtons, MapKey, NoDataIcon, Progress, ReportChips, SettingBadge } from "@/components/status";
import { Alert, Badge, Button, ButtonLink, Card, cx, Skeleton, TextLink, Toast } from "@/components/ui";
import { placeKindLabel } from "@/data/places";
import { sentDetails } from "@/lib/added-places";
import { settingOf } from "@/lib/filters";
import { bySource, sourceNote, type ReportSource } from "@/lib/report-source";
import { useReportSource } from "@/lib/use-report-source";
import { usePlaceConfig } from "@/lib/use-place-config";
import { useIsAdmin } from "@/lib/use-is-admin";
import { useDb } from "@/lib/db";
import { counts, hiddenLabel, hiddenWhy } from "@/lib/report-visibility";
import { useVotes } from "@/lib/use-votes";
import { ageLabel, effectiveNow, placeStatus, type AreaStatus } from "@/lib/status";
import { areaTrends, type AreaTrend, MIN_NOTES, MIN_REPORTS, recentReports, summarizeReports, summaryLines } from "@/lib/summary";
import { chicagoParts } from "@/lib/chicago-time";
import type { ConfirmedRule, Place, Report } from "@/lib/types";
import { patternLines, patternsFooter } from "@/lib/patterns";
import { useAiSummary } from "@/lib/use-ai-summary";
import { usePlacePatterns } from "@/lib/use-place-patterns";
import { useFollows } from "@/lib/use-follows";
import { REPORT_FIELDS, toReport, useReports, type ReportRow } from "@/lib/use-reports";
import { countLabel, emptyLabel, inRange, needsOlder, type ReportRange } from "@/lib/report-range";
import { useOlderReports } from "@/lib/use-older-reports";
import { postedLater } from "@/lib/visit-time";
import { useNow, useWeather } from "@/lib/use-weather";

export const POSTED_KEY = "range-report:posted";

const timeFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short", hour: "numeric", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dateYearFormat = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", month: "short", day: "numeric", year: "numeric" });
// "Sat 9:12 AM" this week; "Nov 17, 5:41 PM" further back; "Jun 1, 2025" in an earlier year.
function whenPosted(iso: string, now: Date | null): string {
  const d = new Date(iso);
  if (!now || now.getTime() - d.getTime() < 6 * 86400_000) return timeFormat.format(d);
  const year = (x: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric" }).format(x);
  return (year(d) === year(now) ? dateFormat : dateYearFormat).format(d);
}

// One area's details, in a pop-up over the map. A native <dialog>: focus moves
// in and back to the map when it closes; Esc, the X or a click outside close it.
function AreaDialog({
  status,
  trend,
  now,
  placeId,
  rule,
  closedVisits,
  sourceNote,
  onClose,
}: {
  status: AreaStatus | null;
  trend?: AreaTrend;
  now: Date;
  placeId: string;
  rule?: ConfirmedRule;
  closedVisits: number;
  sourceNote: string | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const open = status !== null;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="area-dialog-title"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && ref.current?.close()}
      className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-lg border border-rule bg-surface p-0 text-ink shadow-lift backdrop:bg-ink/40"
    >
      {status && (
        <div className="flex flex-col gap-4 p-6">
          <div className="flex items-start justify-between gap-4">
            <h2 id="area-dialog-title" className="text-heading">{status.area.label}</h2>
            <button type="button" onClick={() => ref.current?.close()} aria-label="Close" className="-mr-2 -mt-1 rounded-md p-2 text-muted hover:bg-cream hover:text-ink">
              <svg viewBox="0 0 16 16" className="size-5" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 4 L12 12 M12 4 L4 12" />
              </svg>
            </button>
          </div>
          <AreaDetails status={status} trend={trend} now={now} rule={rule} closedVisits={closedVisits} sourceNote={sourceNote} />
          <div className="flex flex-wrap items-center gap-3 border-t border-rule pt-4">
            <span className="text-body text-muted">{!trend && !status.lastKnown ? "Been here? Be the first to rate it." : "Been here today?"}</span>
            <PostButton placeId={placeId} size="sm" />
          </div>
        </div>
      )}
    </dialog>
  );
}

// Where to post from this page: the report form if signed in; signed out, the
// sign-in pop-up first, which also offers posting as a guest.
// There's exactly one on the page, in the summary card (both versions of it).
function PostButton({ placeId, size = "lg", label = "Post a report" }: { placeId: string; size?: "sm" | "lg"; label?: string }) {
  return (
    <>
      <Show when="signed-in">
        <ButtonLink href={`/places/${placeId}/report`} size={size}>{label}</ButtonLink>
      </Show>
      <Show when="signed-out">
        {/* The sign-in pop-up, with "post as a guest" as the way to carry on without an account. */}
        <Button
          size={size}
          onClick={() =>
            askToSignIn({
              title: "Post a report",
              reason: "Sign in to keep this report in your own practice log, too.",
              next: `/places/${placeId}/report`,
              guest: { label: "post as a guest", href: `/places/${placeId}/report` },
            })
          }
        >
          {label}
        </Button>
      </Show>
    </>
  );
}

// "What golfers say": the rule-based summary once there are MIN_REPORTS
// reports, with the AI's written summary of the notes on top once there are
// enough notes. The AI part is labeled as such and sits above the reports it
// came from, so anyone can check it.
//
// Before that, it's a different-looking card on purpose (dashed, no shadow,
// its own icon, no status colors, since those all mean a condition): how
// many more reports are needed, and a button to post one.
// What the nightly patterns job found in all of this place's reports (the
// lines above only see the last 30 days). Shown once the job has run here.
// Open or closed, remembered in this browser for every place (closed at first:
// while all reports are recent, they mostly repeat the 30-day lines above).
const PATTERNS_OPEN_KEY = "range-report:patterns-open";

function Patterns({ place, now }: { place: Place; now: Date }) {
  const patterns = usePlacePatterns(place.id);
  const [open, setOpenState] = useState(false);
  const bodyId = useId();
  useEffect(() => {
    const t = setTimeout(() => localStorage.getItem(PATTERNS_OPEN_KEY) === "1" && setOpenState(true), 0);
    return () => clearTimeout(t);
  }, []);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    localStorage.setItem(PATTERNS_OPEN_KEY, next ? "1" : "0");
  };
  if (!patterns) return null;
  const lines = patternLines(patterns, place, now);
  return (
    <div className="flex flex-col border-t border-rule pt-3">
      <h3 className="text-body font-semibold">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-2 rounded-md border border-transparent px-2 py-1.5 text-left transition-colors hover:border-ink/15 hover:bg-cream/40"
        >
          Patterns
          <span className="text-label font-normal text-muted">{lines.length || "none yet"}</span>
          <svg viewBox="0 0 16 16" className={cx("ml-auto size-4 text-muted transition-transform duration-300 motion-reduce:transition-none", open && "rotate-180")} aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 6 L8 10 L12 6" />
          </svg>
        </button>
      </h3>
      {/* Slides open like a place card's details; inert while closed. */}
      <div className={cx("grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none", open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
        <div id={bodyId} className="min-h-0 overflow-hidden" inert={!open}>
          <div className="flex flex-col gap-1.5 pt-1.5">
            {lines.length > 0 ? (
              <ul className="flex list-disc flex-col gap-1 pl-5 text-body">
                {lines.map((l) => (
                  <li key={l.text}>
                    {l.text} <span className="text-label font-normal text-muted">· {l.basis}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-body text-muted">No clear patterns yet: each one needs at least 3 reports that agree.</p>
            )}
            <p className="text-label font-normal text-muted">{patternsFooter(patterns)}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

function SummaryCard({ place, reports, now, source }: { place: Place; reports: Report[]; now: Date; source: ReportSource }) {
  const recent = useMemo(() => recentReports(place, reports, now), [place, reports, now]);
  const summary = useMemo(() => summarizeReports(place, reports, now), [place, reports, now]);
  const notedKey = recent.filter((r) => r.note).map((r) => r.id).join(",");
  const ai = useAiSummary(place.id, notedKey, summary !== null, source);

  if (!summary) {
    const have = Math.min(recent.length, MIN_REPORTS);
    const more = MIN_REPORTS - have;
    return (
      <section aria-labelledby="summary" className="flex flex-col gap-3 rounded-lg border-2 border-dashed border-edge/50 bg-cream/60 p-5">
        <div className="flex items-center gap-2 text-muted">
          <NoDataIcon />
          <h2 id="summary" className="text-heading text-ink">Not enough reports yet</h2>
        </div>
        <Progress have={have} need={MIN_REPORTS} label={`${have} of ${MIN_REPORTS} reports in the last 30 days`} />
        <p className="text-body text-muted">
          {more === MIN_REPORTS ? "After a couple of reports" : "After one more report"}, this shows which areas are usually open and when it&apos;s packed.
        </p>
        <Patterns place={place} now={now} />
        <div>
          <PostButton placeId={place.id} size="sm" label={more === MIN_REPORTS ? "Post the first report" : "Post a report"} />
        </div>
      </section>
    );
  }

  return (
    <Card as="section" className="flex flex-col gap-3" labelledBy="summary">
      <h2 id="summary" className="text-heading">What golfers say</h2>
      {ai.status === "loading" && (
        <div role="status" className="flex flex-col gap-2">
          <span className="sr-only">Summarizing notes…</span>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      )}
      {ai.status === "ok" && (
        <div className="flex flex-col gap-1">
          <p className="text-body">{ai.text}</p>
          <p className="text-label font-normal text-muted">
            Written by AI from {ai.reports} reports and {ai.notes} notes. It can get things wrong; the reports are below.
          </p>
        </div>
      )}
      <ul className="flex list-disc flex-col gap-1 pl-5 text-body">
        {summaryLines(summary).map((l) => <li key={l}>{l}</li>)}
      </ul>
      <Patterns place={place} now={now} />
      {ai.status === "few_notes" && (
        <Progress
          have={ai.notes}
          need={MIN_NOTES}
          label={`${ai.notes} of ${MIN_NOTES} notes until a written summary of what golfers said`}
        />
      )}
      <div className="flex flex-wrap items-center gap-3 border-t border-rule pt-3">
        <span className="text-body text-muted">Been here today?</span>
        <PostButton placeId={place.id} size="sm" />
      </div>
    </Card>
  );
}

// On a place a golfer asked for: who can see it, and what happens next.
function AddedNote({ place, added }: { place: Place; added: NonNullable<Place["added"]> }) {
  const day = new Date(added.requestedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" });
  if (added.status === "approved")
    return <p className="text-label font-normal text-muted">Added by a golfer and approved by Range Report. Its hours and areas come from the golfer who asked.</p>;
  return (
    <div className="flex flex-col gap-1 rounded-lg border-2 border-dashed border-edge/40 bg-cream/60 px-4 py-3">
      <p className="flex items-center gap-1.5 text-body font-semibold text-ink">
        <svg viewBox="0 0 16 16" className="size-4" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
          <path d="M5.5 7 V5 a2.5 2.5 0 0 1 5 0 V7" />
        </svg>
        {added.status === "pending" ? "Only you can see this place" : "Not added to Range Report"}
      </p>
      <p className="text-body text-muted">
        {added.status === "pending"
          ? `You asked for it on ${day}, and a Range Report admin will review it. Until then, it and your reports here are visible only to you. Once it's approved, it's a place for everyone and your reports here are shared like any other.`
          : `${added.adminNote ? `An admin said: “${added.adminNote}”. ` : ""}It stays here for you, private, so you can keep posting and logging your practice.`}
      </p>
      {added.mine && (
        <details className="group mt-1">
          <summary className="w-fit cursor-pointer text-label font-semibold text-ink hover:underline">What you sent</summary>
          <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-body">
            {sentDetails(place).map((d) => (
              <div key={d.label} className="contents">
                <dt className="font-semibold text-muted">{d.label}</dt>
                <dd className="break-words text-ink">{d.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-label font-normal text-muted">Something wrong? Tell the admin in a report note here; they can fix the hours when they review it.</p>
        </details>
      )}
    </div>
  );
}

export function PlaceView({ place: basePlace }: { place: Place }) {
  const placeId = basePlace.id;
  // The place, with what admins have set (confirmed statuses, hours) merged in.
  const { withConfig, reload: reloadConfig } = usePlaceConfig();
  const place = useMemo(() => withConfig(basePlace), [withConfig, basePlace]);
  const isAdmin = useIsAdmin();
  const { reports: allReports, loaded, error, live, retry, update } = useReports();
  const { db } = useDb();
  // How far back the Recent reports list goes (and the reports past the 30
  // days the app keeps, loaded when "Past year" or "All time" is picked).
  const [range, setRange] = useState<ReportRange>("month");
  const older = useOlderReports(placeId, range);
  const updateOlder = older.update;
  // After a vote, read that report again so its counts update even without Realtime.
  const refetch = useCallback(
    async (id: string) => {
      const { data } = await db.from("reports").select(REPORT_FIELDS).eq("id", id).single();
      if (!data) return;
      const r = toReport(data as ReportRow);
      update(r);
      updateOlder(r);
    },
    [db, update, updateOlder],
  );
  const votes = useVotes(refetch);
  const [showHidden, setShowHidden] = useState(false);
  // "Reports from": applied once, here, so the map, summary and list agree.
  const source = useReportSource();
  const sourced = useMemo(() => bySource(allReports, source), [allReports, source]);
  // Hidden reports (by an admin, or voted down) don't count toward anything;
  // they're still listed, behind "Show hidden reports".
  const reports = useMemo(() => sourced.filter(counts), [sourced]);
  // Admin suggestions look at every report that counts, whatever "Reports from" says.
  const everyCounting = useMemo(() => allReports.filter(counts), [allReports]);
  const weather = useWeather();
  const clock = useNow();
  // Never behind the newest report (a slow device clock would hide it).
  const now = useMemo(() => clock && effectiveNow(clock, reports), [clock, reports]);
  const follows = useFollows();
  const [toast, setToast] = useState<string | null>(null);

  // Coming back from the report form: say it worked. sessionStorage only exists
  // in the browser, so it's read after mount (in a callback, not the effect body).
  useEffect(() => {
    const t = setTimeout(() => {
      if (sessionStorage.getItem(POSTED_KEY) !== placeId) return;
      sessionStorage.removeItem(POSTED_KEY);
      setToast("Report posted. Thanks for telling everyone.");
    }, 0);
    return () => clearTimeout(t);
  }, [placeId]);

  const w = weather.status === "ok" ? weather.byPlace[place.id] : undefined;
  // Until the browser clock starts, status is computed at a fixed time and not
  // shown (the tiles show skeletons while `ready` is false).
  const status = useMemo(
    () => placeStatus(place, reports, now ?? new Date(0), weather.status === "ok" ? { stormNow: !!w?.stormNow } : null),
    [place, reports, now, weather.status, w],
  );
  const ready = loaded && now !== null;
  // The area whose details pop-up is open, if any.
  const [selected, setSelected] = useState<string | null>(null);
  // How each area has been rated in the last 30 days, for the details pop-up.
  const recent30 = useMemo(() => (now ? recentReports(place, reports, now) : []), [place, reports, now]);
  const trends = useMemo(() => new Map(areaTrends(place, recent30).map((t) => [t.areaId, t])), [place, recent30]);
  const closedVisits = recent30.filter((r) => !r.placeOpen).length;
  // What admins have set that's in effect today: shown in the area pop-up and
  // under Published info, so the note they wrote is always somewhere to read.
  const today = now ? chicagoParts(now).dateKey : null;
  const activeRules = (place.confirmed ?? []).filter((c) => today && c.startsOn <= today && (!c.endsOn || today <= c.endsOn));
  const ruleFor = (areaId: string) => activeRules.find((c) => c.areaId === areaId) ?? activeRules.find((c) => c.areaId === null);
  const areaName = (id: string | null) => (id === null ? "Whole place" : (place.areas.find((a) => a.id === id)?.label ?? id));
  // The Recent reports list: this place, in the picked range, as "Reports
  // from" says. The live 30 days win over the older copies (newer counts).
  const listed = useMemo(() => {
    if (!now) return [];
    const mine = sourced.filter((r) => r.placeId === place.id);
    const extra = needsOlder(range) ? bySource(older.reports, source).filter((r) => !mine.some((m) => m.id === r.id)) : [];
    return [...mine, ...extra].filter((r) => inRange(r, range, now)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [sourced, older.reports, source, place.id, range, now]);
  const counted = listed.filter(counts);
  const hiddenOnes = listed.filter((r) => !counts(r));
  // Ten at a time; back to ten when the range changes.
  const [shownFor, setShownFor] = useState<{ range: ReportRange; n: number }>({ range: "month", n: 10 });
  const shownN = shownFor.range === range ? shownFor.n : 10;
  const recent = counted.slice(0, shownN);
  const listLoading = !loaded || older.loading;
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lon}`;

  // One report in the list (a render function, not a component defined in
  // here, so React doesn't rebuild every row on each update).
  const reportItem = (r: Report) => {
    const why = hiddenWhy(r);
    return (
      <li key={r.id} className="flex flex-col gap-2 px-4 py-3">
        <p className="flex flex-wrap items-center gap-2 text-label text-muted">
          {whenPosted(r.createdAt, now)} · {now && ageLabel(now.getTime() - new Date(r.createdAt).getTime())}
          {postedLater(r.createdAt, r.postedAt) && <span>· {postedLater(r.createdAt, r.postedAt)}</span>}
          {r.source === "guest" && <GuestTag />}
        </p>
        {why && <p className="text-label font-semibold text-muted">{hiddenLabel(why)}</p>}
        {/* Same chips as the place cards and My Log. */}
        <ReportChips place={place} report={r} />
        {r.note && <p className="text-body italic text-ink/80">&ldquo;{r.note}&rdquo;</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
        <VoteButtons
          up={r.upVotes ?? 0}
          down={r.downVotes ?? 0}
          mine={votes.isMine(r.id)}
          myVote={votes.myVote(r.id)}
          onVote={(v) =>
            votes.signedIn
              ? votes.vote(r.id, v)
              : askToSignIn({ title: "Vote on reports", reason: "Sign in to vote reports up or down. Votes help everyone see which reports to trust." })
          }
        />
        {isAdmin && (
          <button
            type="button"
            onClick={async () => {
              const hide = !r.hiddenAt;
              const reason = hide ? window.prompt("Why hide this report? (shown with it)", "Not about this facility") : null;
              if (hide && reason === null) return;
              const { error } = await db.rpc("admin_hide_report", { p_report_id: r.id, p_hidden: hide, p_reason: reason });
              if (error) window.alert(`Couldn't ${hide ? "hide" : "unhide"} it: ${error.message}`);
              else refetch(r.id);
            }}
            className="rounded-sm text-label font-semibold text-muted hover:text-error hover:underline"
          >
            {r.hiddenAt ? "Unhide (admin)" : "Hide (admin)"}
          </button>
        )}
        </div>
      </li>
    );
  };

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4">
        <TextLink href="/" className="w-fit">← All places</TextLink>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-display">{place.name}</h1>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body text-muted">
              <SettingBadge setting={settingOf(place)} />
              <span>{[place.neighborhood, placeKindLabel(place), place.address].filter(Boolean).join(" · ")}</span>
            </p>
          </div>
          {/* Shown to guests too: tapping it asks them to sign in (and follows once they have). */}
          <FollowButton following={follows.following.has(place.id)} name={place.name} onToggle={() => follows.toggle(place.id, place.name)} />
        </div>

        {place.added && <AddedNote place={basePlace} added={place.added} />}

        <div className="flex flex-wrap items-center gap-3">
          {ready ? <HoursBadge hours={status.hours} /> : <Skeleton className="h-7 w-40 rounded-full" />}
          {status.crowd ? (
            <Badge tone="brass">{crowdWord[status.crowd.level]} · {status.crowd.age}</Badge>
          ) : (
            status.hours.open && <span className="text-label font-normal text-muted">No crowd report in the last 2 hours</span>
          )}
          {w && (
            <span className="text-label font-normal text-muted">
              {w.tempF}°F (feels {w.feelsLikeF}°) · {w.label} · wind {w.windMph} mph
            </span>
          )}
          {weather.status === "error" && <span className="text-label font-normal text-muted">Weather unavailable</span>}
        </div>

        <div className="flex flex-wrap gap-3">
          <ButtonLink href={directions} variant="secondary" size="lg" target="_blank" rel="noopener noreferrer">Directions</ButtonLink>
        </div>
      </section>

      {error && (
        <Alert tone="error" title="Couldn't load reports" action={<Button size="sm" variant="secondary" onClick={retry}>Try again</Button>}>
          The areas below are from published hours and seasons only.
        </Alert>
      )}
      {follows.error && <Alert tone="error" title={follows.error} onDismiss={follows.clearError} />}

      <section className="flex flex-col gap-4" aria-labelledby="areas">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="areas" className="text-heading">Right now</h2>
          <LiveDot live={live} compact />
        </div>
        {/* Directly above the map, in the eye-line of the colors it changes. */}
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="text-label font-semibold text-muted">Reports from</span>
            <ReportSourcePicker />
          </div>
          {sourceNote[source] && <p className="text-label font-semibold text-limited">{sourceNote[source]}</p>}
        </div>
        {ready ? (
          // The heat map is the whole section: its key beside it on wide
          // screens, below it on phones. Tapping an area opens its details.
          <div className="grid items-start gap-6 lg:grid-cols-12">
            <div className="lg:col-span-8 2xl:col-span-7">
              <FacilityMap place={place} status={status} onSelect={setSelected} wholeRule={activeRules.find((c) => c.areaId === null)} />
            </div>
            <div className="lg:col-span-4 2xl:col-span-5">
              <MapKey />
            </div>
          </div>
        ) : (
          <div className="grid items-start gap-6 lg:grid-cols-12" role="status">
            <span className="sr-only">Loading reports…</span>
            <Skeleton className="aspect-[15/8] w-full lg:col-span-8 2xl:col-span-7" />
          </div>
        )}
      </section>

      {ready && isAdmin && <AdminPanel place={place} reports={everyCounting} now={now} onChanged={reloadConfig} />}

      {ready && (
        <AreaDialog
          status={status.areas.find((a) => a.area.id === selected) ?? null}
          trend={selected ? trends.get(selected) : undefined}
          now={now}
          placeId={place.id}
          rule={selected ? ruleFor(selected) : undefined}
          closedVisits={closedVisits}
          sourceNote={sourceNote[source]}
          onClose={() => setSelected(null)}
        />
      )}

      {/* Summary and published info side by side on wide screens, stacked on
          smaller ones. items-start: each card is only as tall as its content
          (stretching the shorter one to match left a lot of empty space). */}
      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        <div className="lg:col-span-7">{ready && <SummaryCard place={place} reports={reports} now={now} source={source} />}</div>

        <Card tone="cream" as="section" className="flex flex-col gap-2 lg:col-span-5" labelledBy="published">
          <h2 id="published" className="text-heading">Published info</h2>
          {activeRules.length > 0 && (
            <div className="flex flex-col gap-1 rounded-md border-l-4 border-brass bg-surface px-3 py-2">
              <p className="flex items-center gap-1.5 text-label font-semibold text-ink">
                <AdminStar />
                Set by a Range Report admin
              </p>
              <ul className="flex flex-col gap-1 text-body">
                {activeRules.map((c) => (
                  <li key={c.id}>
                    <span className="font-semibold">{areaName(c.areaId)}: {c.condition}.</span> {c.note}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {place.hoursUpdated && (
            <p className="text-body">
              <span className="font-semibold">Hours updated by Range Report</span> on {new Date(place.hoursUpdated.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Chicago" })}
              {place.hoursUpdated.note ? `: ${place.hoursUpdated.note}` : "."}
            </p>
          )}
          <p className={place.hoursUpdated ? "text-label font-normal text-muted" : "text-body"}>{place.hoursUpdated ? `Published: ${place.hoursNote}` : place.hoursNote}</p>
          {place.seasons.length > 0 && (
            <ul className="list-disc pl-5 text-body">
              {place.seasons.map((s) => <li key={s.from + s.note}>{s.note}</li>)}
            </ul>
          )}
          <p className="text-label font-normal text-muted">Checked Nov 16, 2026. A golfer&apos;s report always beats these.</p>
          <a href={place.website} target="_blank" rel="noopener noreferrer" className="w-fit rounded-sm font-semibold text-green underline decoration-green/40 decoration-2 underline-offset-[3px] hover:decoration-green">
            Their website
          </a>
        </Card>
      </div>

      <section className="flex flex-col gap-3" aria-labelledby="recent">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id="recent" className="text-heading">Recent reports</h2>
            {/* Hidden ones left out, as "Reports from" says, like the map and summary. */}
            {!listLoading && counted.length > 0 && (
              <p className="text-body text-muted" aria-live="polite">
                {countLabel(counted.length, range)}
                {older.capped ? "+" : ""}
              </p>
            )}
          </div>
          <RangeMenu value={range} onChange={setRange} />
        </div>
        {listLoading && loaded && (
          <div role="status" className="flex flex-col gap-2">
            <span className="sr-only">Loading older reports…</span>
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        )}
        {!listLoading && counted.length === 0 && (
          <p className="text-body text-muted">
            {emptyLabel(range)} {range === "month" || range === "week" ? "If you're here today, yours will be the first." : ""}
          </p>
        )}
        {votes.error && <Alert tone="error" title={votes.error} onDismiss={votes.clearError} />}
        {!listLoading && recent.length > 0 && (
          <ol className="flex flex-col divide-y divide-rule rounded-lg border border-rule">
            {recent.map(reportItem)}
          </ol>
        )}
        {!listLoading && counted.length > recent.length && (
          <button
            type="button"
            onClick={() => setShownFor({ range, n: shownN + 10 })}
            className="inline-flex w-fit items-center gap-1 rounded-sm text-label font-semibold text-green hover:underline"
          >
            Show {Math.min(10, counted.length - recent.length)} more ({recent.length} of {counted.length} shown)
            <svg viewBox="0 0 16 16" className="size-4" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 6 L8 10 L12 6" />
            </svg>
          </button>
        )}
        {/* Like hidden comments: out of the way, never gone. */}
        {!listLoading && hiddenOnes.length > 0 && (
          <div className="flex flex-col gap-2">
            <button
              type="button"
              aria-expanded={showHidden}
              onClick={() => setShowHidden(!showHidden)}
              className="inline-flex w-fit items-center gap-1 rounded-sm text-label font-semibold text-muted hover:text-ink hover:underline"
            >
              {showHidden ? "Hide" : "Show"} {hiddenOnes.length} hidden report{hiddenOnes.length === 1 ? "" : "s"}
              <svg viewBox="0 0 16 16" className={`size-4 transition-transform ${showHidden ? "rotate-180" : ""}`} aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 6 L8 10 L12 6" />
              </svg>
            </button>
            {showHidden && (
              <ol className="flex flex-col divide-y divide-rule rounded-lg border border-dashed border-edge/40 bg-cream/40 opacity-90">
                {hiddenOnes.map(reportItem)}
              </ol>
            )}
          </div>
        )}
      </section>

      <Toast message={toast} onDone={() => setToast(null)} />
    </div>
  );
}
