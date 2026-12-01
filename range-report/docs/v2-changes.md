# What changed since v1, and why

v1 shipped on Nov 17, 2026. v2 is what's on `main` for the project fair on Dec 1. Area of focus: **Systems**.

The plan behind these changes is in [v2-plan.md](v2-plan.md), and the security pass is in [security-pass.md](security-pass.md). The commits since v1 start at `af971b1` ("Plan the last 4 days around the v1 feedback").

## 1. Where people got stuck in v1, and what changed

Most of this came from Lauren's video review of v1, which is kept locally and not in the repo.

| Where it was hard | What v2 does instead |
| --- | --- |
| The first screen was a welcome pop-up: a wall of text on top of a busy page. | A calm landing section with the headline ("Get the read before you drive."), one line, and a drawing of Chicago's weather right now. "See the places" reveals the list. The pop-up's content became a **How it works** page, with illustrations. |
| There was no navigation, and sign-in was asked for up front. | A header menu (Places, Map, How it works, My Log, plus Admin for admins) that collapses to a Menu button on phones. Sign-in is asked for only when you follow or post, in a pop-up that says what you gain. |
| "Why do I have to sign in to post? Couldn't someone just make spam accounts?" | **Guests can post.** Their reports are marked "Guest", rate limited by a salted hash of their IP address in the database, and a **Reports from: Everyone / Golfers with accounts / Guests** filter removes them from everything at once. |
| The cards were hard to scan. "Range" appeared on some cards and not others, and it wasn't clear it meant a driving range. | Plain area names (Driving range, Short game area, Putting green, Simulator bays) and three fixed lines per card. **Practice filters** on Home: what you want to practice, and Open now. |
| "Last report 5 days ago" sat next to the weather and read like a weather report. | The card footer labels them separately: **Golfer report:** … and **Weather now:** …. |
| After signing in, it wasn't clear what you gained. | Signed-in golfers get **Your places** at the top of Home (the places they follow, shown with a bookmark), My Log, and requests for new places. The sign-in pop-up lists what you gain: follows and a private log. |

## 2. Checkpoint #2 (Dec 1): where people got stuck in v2, and what changed

Three golfers used v2. Each was asked to post two reports, one for the day before and one for that day. Their words are kept private; this is a summary.

| Where it was hard | What changed (same day) |
| --- | --- |
| Logging yesterday's visit and today's back to back at one place was refused as "posted too recently". | The 10-minute limit now means *the same visit* posted twice. Two different visits can be logged one after another. |
| There was nowhere to say when the visit was. A Sunday visit looked like it had just happened, so its "Walk right in" showed as the crowd right now. | **"When were you there?"** on the form: Just now, or Earlier (a day in the last week and a time). Reports store when the visit was (`visited_at`) as well as when it was posted. Status, ages, Recent reports, My Log, the AI summary and the nightly patterns all use the visit time, and a late report says "posted Tue". The database refuses future visits and anything older than 7 days (`supabase/tests/visit_time.sql`). |
| Requesting a place failed with a raw "database constraint" error that didn't say which field was wrong. After a retry, the opening time the golfer had entered (8 AM) was saved as the form's default (9 AM). | A half-typed time (which the browser reports as empty) is caught before sending. The form previews the hours it will send ("every day, 8 AM to 9 PM"), a refused field is named in words, and the new place's page has a **What you sent** list to check every detail. |
| The short game filter found a dome, but its short game area had no ratings, and the card's plain chip didn't say so. | Areas with no ratings say "no recent ratings", and the area's panel says "Be the first to rate it". |
| Most practice happens on the course, but a session in My Log has to belong to a practice facility. | **Not done yet.** Planned after the fair: My Log sessions that aren't at a facility. |

## 3. Systems work (the area of focus)

All of these are enforced in the database (Postgres row-level security, plus `security definer` functions that check who's asking), not only in the app.

- **Guest posting.** `post_guest_report()` is the only way a guest can post.
  - Limits per device: the same visit can't be posted twice within 10 minutes, at most 2 reports per place an hour, and 10 a day. Per place: guests from 6 other devices in an hour, or 12 guest reports, and the next guest is asked to sign in.
  - The IP address is never stored, only a salted hash of it (of the /64 network, for IPv6), kept with the report's id for 24 hours to enforce the limits, then deleted by a job every 15 minutes. Reports themselves carry no IP, hash or user id.
  - Retries are idempotent: the same report id can't post twice.
- **Votes and hiding.**
  - Votes: one per golfer, never on your own report. A report that is down by 2 or more votes stops counting toward status, and "Show N hidden reports" brings it back into view.
  - Admins can hide an abusive report. It's kept, with a reason, never deleted.
- **Admins.**
  - A private list of admins in the database. Every admin action is a function that checks `is_admin()` itself.
  - **Confirmed statuses** turn what golfers keep reporting into a standing status. They rank above published seasons and below fresh reports, so a new report still wins.
  - **Admin hours** replace a place's published hours.
  - The status order is: hours, storm, closure reports, newest rating, admin-confirmed, season, hours.
- **Suggestions for admins.** These are computed from reports:
  - golfers agree on something that isn't confirmed yet;
  - golfers contradict a published season;
  - recent reports disagree with a confirmed status;
  - notes mention a different closing time.

  They're collected on an **Admin page**, reached from an Admin tab that only admins see, with a count.
- **Nightly patterns job.** `pg_cron` rebuilds a `place_patterns` table every night at 4:10 AM Chicago time, from all report history.
  - It finds when each place tends to be packed or quiet (weekday × part of the day) and how each area is usually rated by month.
  - A pattern needs 3 or more reports with 60% or more agreeing. Hidden reports are left out.
  - Place pages show it as a collapsible **Patterns** block. Admins can rebuild it from the Admin page.
  - It's tested against fixture rows in a rolled-back transaction (`supabase/tests/place_patterns.sql`).
- **Request a place.** For places outside Chicago, or ones that are just missing.
  - A signed-in golfer fills in a form with a map pin (search by OpenStreetMap's Nominatim, or click or drag the pin).
  - The place works at once, but only for them, until an admin approves it.
  - The database enforces "only them": reports are readable only at places you can see, a trigger refuses reports at places you can't see, and who asked is a column no one can read through the API.
  - Limits: 3 waiting requests at once, and 5 a day.
  - Tested in `supabase/tests/added_places.sql`.
- **Real-time.** Reports (with their votes and hiding), confirmed statuses, admin hours and place requests all update live, so an admin's approval or a new report appears without a reload.
- **One source of truth for status.** Home, the city map and place pages share one hook (`usePlaceStatuses`), and one filtered report list feeds `placeStatus()`. A pin, a card and a place page can't disagree.

## 4. Design

- **City map (`/map`).** Leaflet and OpenStreetMap tiles, no key.
  - A pin per place, colored like its hours badge.
  - The same filters as Home, shared, so a filter set on one holds on the other.
  - A list beside the map, and a card for the picked place.
  - Ctrl/⌘ + scroll zooms and dragging moves, so the page still scrolls normally.
- **Admin marks are quiet but distinct.** Anything an admin set is lined with small stars:
  - a whole place gets one frame of stars around the facility map;
  - a single area gets stars along its outline.

  Follow moved to a bookmark icon, so stars mean only one thing.
- **Place pages.**
  - Report counts appear next to Recent reports and in each card's Details.
  - Recent reports have a **Time range** menu (Past week, Last 30 days, Past year, All time).
  - Patterns fold away.
- **Cards.**
  - Cards line up in each row.
  - Long names end in "…" and open to the full name when Details opens, with a smooth animation.
  - The whole Details row is the hit area, with a faint outline on hover.
- **States.**
  - The pages that need them have loading, empty and error states: "No saved places yet", "This place isn't here", "Only you · waiting for review", the Admin page when signed out or not an admin, and the map before tiles load.

## 5. Planned but not done, and why

- **On-course sessions in My Log** (from checkpoint #2): planned after the fair.
- **Editing and updating past reports** was moved after the fair. The design is in the plan: an edit keeps the report's time; an update is a new, linked report.
- **The practice plan, a separate simulator form, a Playwright two-user test and a weather worker** were all moved after the fair. They were cut in the order the plan set, to keep the work from being half-done.
- **Requested places have known limits:** they assume Chicago time, have no weather check, and use the request's simple hours (the same every day) until an admin edits them.
