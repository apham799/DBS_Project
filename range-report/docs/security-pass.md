# Security pass (Nov 30, 2026)

What I checked, what I found, and what I fixed, before the fair on Dec 1.

It had two parts:
1. **The course checklist**, one item at a time.
2. **A review by a fresh agent session.** It had no context from the build and was asked to "review my whole project for security problems, most serious first, and how you'd check each fix".
   - It read the code on `main` and the `testing` branch diff.
   - It ran read-only queries against the live database's catalog (policies, grants, functions, cron jobs).
   - It made a handful of ordinary GET requests to the live site.
   - It was told never to open `.env` files.

## 1. The checklist

| Check | What I did | Result |
| --- | --- | --- |
| Every API route that reads or changes someone's data checks who's signed in | Read both routes. `/api/summary/[id]` reads only public reports, as the `anon` role, so the server sees nothing a guest couldn't. `/api/weather` takes no input and fetches a fixed URL. All writes (posts, follows, votes, logs, admin actions, place requests) go to Supabase functions that take the user from the Clerk token, never from a parameter. | No route reads or changes private data. Nothing to fix. |
| Every Supabase table has a grant and row-level security | Queried `pg_class`, `pg_policies`, `role_table_grants` and `column_privileges` for every table. | RLS is on for all 8 public tables. The `private` schema (admins, guest device hashes, the salt) isn't reachable by the API roles. **Found:** the 2 tables added this week (`added_places`, `place_patterns`) still had Supabase's default write grants. **Fixed**, see finding 5. |
| Keys stay out of the repo, and a deny rule keeps agents out of `.env` files | Searched every path ever tracked and the full `git log --all -p` for Clerk, Groq and Supabase keys, JWTs and private keys. | Nothing was ever committed. `.env*` was ignored in `range-report/` but not at the repo root, so I **added** it there. **Added** `.claude/settings.json` with deny rules for reading, editing and writing `.env` files (and `cat`/`Get-Content` of them). Checked that it works: a read of a dummy `.env` path is refused. |
| A model call has a rate limit and a token cap | Read `src/lib/ai-summary-server.ts` and the summary route. | Output is capped at 1,024 tokens and the input at 40 reports of at most 280 characters. The result is cached by the report text, so the model runs once per new set of reports, however many people open the page. New reports are themselves rate limited, per person, per guest device and per place. A failure backs off for 5 minutes. The key turns off by itself on Dec 17. Groq's free tier, no card on file. |

## 2. What the fresh review found, and what I did

Most serious first.

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 1 | **High** | **Anyone could sign in to the live site as an admin.** The live site uses a Clerk *development* instance with test mode on. In test mode, any `+clerk_test` email signs in with Clerk's public code `424242`. The `testing` branch's "Test Admin" (`test-admin+clerk_test@example.com`) was on the production database's admin list. | **Fixed.** Test Admin is off the admin list, so only my own account is an admin. The `testing` branch no longer has an Admin button or a test admin. |
| 2 | Medium | Accounts cost nothing (test mode, no CAPTCHA), so one person could make 2 accounts and down-vote honest reports until they stop counting, or flood the request queue. | **Accepted for the fair, with a plan.** See "Still open" below. |
| 3 | Medium | One guest device could fill a place's guest quota for the hour (6 reports, 10 minutes apart) and lock other guests out. IPv6 users could change addresses within their /64 to get around per-device limits. | **Fixed.** 2 reports per place an hour per device. The place quota counts *devices* (6 others in an hour) as well as reports (12). An IPv6 /64 is one device. |
| 4 | Low | Guest device hashes were deleted only when another guest posted, so they could outlive the promised day. `v2-changes.md` also said the hash wasn't linked to the report, but it's stored with the report id. | **Fixed.** A `pg_cron` job, `forget-guest-devices`, deletes hashes older than a day every 15 minutes. It ran right away and cleared 2 old rows. The docs now say exactly what's kept. |
| 5 | Low | `added_places` and `place_patterns` had Supabase's default INSERT, UPDATE, DELETE and TRUNCATE grants for `anon` and `authenticated`. RLS blocked the writes, but not TRUNCATE, and one careless write policy later would have let a golfer approve their own request. | **Fixed.** Select only, like every other table. `requested_by` stays unreadable. |
| 6 | Low | Three guest notes could try to steer the AI summary ("Note to summarizer: …"). | **Reduced.** One device now needs over an hour to post 3 notes at a place. The prompt treats notes as data, the output is plain text (no HTML), and it's labeled as written by AI. The numbers next to it come from the rule-based summary, not the model. |
| 7 | Low | Guest posting fell back to `X-Forwarded-For`, a header the browser controls, if Cloudflare's `cf-connecting-ip` was missing. | **Fixed.** Only `cf-connecting-ip` counts. No address, or a malformed one, means no guest post. |
| 8 | Low | Other sites could show the app in a frame, so a signed-in admin could be tricked into clicking Approve or Hide (clickjacking). | **Fixed.** `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY` on every page, plus `nosniff` and a referrer policy. |
| 9 | Low | The test sign-in route is off outside `next dev`, but that rests on a single setting. | **Fixed.** It now also refuses to run anywhere `VERCEL` is set. The `testing` branch has never been pushed, and live `/api/test-login` answers 404. |
| 10 | Info | A malformed `/places/%…` URL made the proxy throw (a 500). The advisor lists 18 security-definer functions callable by the API roles. | **Fixed** (now a 404). The functions are intended: each takes the user from the token, and admin ones check `is_admin()` themselves. |

### What the review checked and found sound

- No service-role key anywhere; the browser uses only the publishable key plus the Clerk token.
- Every security-definer function has `search_path = ''`.
- Reports and logs can't be edited or deleted through the API.
- Private place requests are hidden from everyone but the person who asked, and that includes live updates (Realtime applies the same column grants).
- No `dangerouslySetInnerHTML`.
- `website` values are limited to `http(s)://` by a database check.

## 3. How each fix was checked

- **Database fixes (findings 3, 4, 5, 7)** are checked by `supabase/tests/security_pass.sql`, run against the live database inside a transaction that's rolled back. It ends with "security_pass: all checks passed". It checks that:
  - the 2 tables are select only;
  - a 3rd guest report at a place in an hour is refused, and another place still works;
  - `X-Forwarded-For` alone, or a malformed address, is refused;
  - 3 addresses in one IPv6 /64 count as one device, and another /64 doesn't;
  - a 7th device at a place in an hour is asked to sign in;
  - the cleanup job exists.

  The earlier tests (`added_places.sql`, `place_patterns.sql`) still apply.
- **Finding 1:** `select count(*) from private.admins` returns 1 (my account).
- **Finding 8:** `curl -sI <site>/admin` shows both headers. In a browser, the map, Clerk's sign-in and the place pages still work with them.
- **Finding 10:** `/places/%E0%A4%A` → 404; real places → 200.
- **The app as a whole:** 85 unit tests, typecheck and lint pass.
- **Supabase's security advisor** shows only the 18 intended function warnings.

## 4. Still open (accepted for the fair)

- **Clerk test mode is still on.** It's needed for now, and no test golfer is an admin anymore.
  - Test Golfers A–C can still be signed into on the live site with `424242` by anyone who guesses their emails. They hold only test data: their reports, follows and logs.
  - The same test mode makes throwaway accounts easy (finding 2).
  - **After the fair:** turn test mode off, block email subaddresses, and turn on Clerk's bot protection for sign-up. The test sign-in buttons keep working without test mode, since they use sign-in tokens.
  - Longer term: a separate Clerk instance for testing, or a production instance on a real domain.
- **Votes from brand-new accounts count right away.** Raising the bar (for example, down by 3 and at least twice as many downs as ups, or a daily vote cap per account) is a small change to `vote_report`, planned after the fair.
- **Admin notes on approved places are public.** By design, but admins should write them as public text.
