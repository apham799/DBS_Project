-- When the visit was, not just when it was posted (checkpoint #2, Dec 1).
--
-- Golfers log visits later ("yesterday", "Sunday"), but a report only had
-- created_at, the posting time. So a Sunday report's "Walk right in" showed as
-- the crowd right now, and logging two visits to one place back to back was
-- refused as "posted a few minutes ago".
--
--   visited_at  when the golfer was there: now, or up to 7 days back. Status,
--               ages, the 30-day window, Recent reports and patterns all use it.
--   created_at  still when it was posted (rate limits, "posted later").

alter table public.reports add column visited_at timestamptz;
update public.reports set visited_at = created_at where true;
alter table public.reports
  alter column visited_at set default now(),
  alter column visited_at set not null,
  add constraint reports_visited_at_valid check (
    visited_at <= created_at + interval '5 minutes' and visited_at >= created_at - interval '8 days'
  );
create index reports_visited_at_idx on public.reports (visited_at desc);
create index reports_place_visited_idx on public.reports (place_id, visited_at desc);

-- The visit time a golfer sends: now if none, and never ahead of now (a few
-- minutes of clock difference aside) or more than 7 days back.
create function private.visit_time(p_visited_at timestamptz) returns timestamptz
language plpgsql stable set search_path = '' as $$
begin
  if p_visited_at is null then
    return now();
  end if;
  if p_visited_at > now() + interval '5 minutes' or p_visited_at < now() - interval '7 days' then
    raise exception 'Pick a time in the last 7 days' using errcode = '22023';
  end if;
  return least(p_visited_at, now());
end;
$$;

-- Signed-in posting. The 10-minute rule now means "the same visit, posted
-- twice": a report you posted here in the last 10 minutes about a time within
-- an hour of this one. Two different visits can be logged back to back.
drop function public.post_report(text, boolean, jsonb, text, text, text, text, uuid);
create function public.post_report(
  p_place_id text, p_place_open boolean, p_areas jsonb, p_crowd text, p_note text, p_changed_decision text,
  p_public_note text default null, p_id uuid default null, p_visited_at timestamptz default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  uid text := (select auth.jwt() ->> 'sub');
  rid uuid := coalesce(p_id, gen_random_uuid());
  v_areas jsonb := case when p_place_open then coalesce(p_areas, '{}') else '{}' end;
  v_visited timestamptz;
begin
  if uid is null then
    raise exception 'Sign in to post a report' using errcode = '42501';
  end if;

  if p_id is not null and exists (select 1 from public.reports where id = p_id) then
    if exists (select 1 from public.practice_logs where report_id = p_id and user_id = uid) then
      return p_id;
    end if;
    raise exception 'That report id is taken' using errcode = '23505';
  end if;

  v_visited := private.visit_time(p_visited_at);

  if cardinality(public.place_area_ids(p_place_id)) = 0 then
    raise exception 'Unknown place' using errcode = '23514';
  end if;
  if exists (select 1 from jsonb_object_keys(v_areas) k where not (k = any (public.place_area_ids(p_place_id)))) then
    raise exception 'That place has no such area' using errcode = '23514';
  end if;

  if exists (
    select 1 from public.practice_logs l join public.reports r on r.id = l.report_id
    where l.user_id = uid and l.place_id = p_place_id and l.created_at > now() - interval '10 minutes'
      and r.visited_at between v_visited - interval '1 hour' and v_visited + interval '1 hour'
  ) then
    raise exception 'You just posted about this visit' using errcode = 'RR429';
  end if;
  if (select count(*) from public.practice_logs where user_id = uid and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That''s a lot of reports for one day' using errcode = 'RR429';
  end if;

  insert into public.reports (id, place_id, place_open, areas, crowd, note, visited_at)
  values (rid, p_place_id, p_place_open, v_areas, case when p_place_open then p_crowd end, nullif(btrim(p_public_note), ''), v_visited);

  insert into public.practice_logs (user_id, report_id, place_id, note, changed_decision)
  values (uid, rid, p_place_id, nullif(btrim(p_note), ''), p_changed_decision);

  return rid;
end;
$$;
revoke execute on function public.post_report(text, boolean, jsonb, text, text, text, text, uuid, timestamptz) from public, anon;
grant execute on function public.post_report(text, boolean, jsonb, text, text, text, text, uuid, timestamptz) to authenticated;

-- Guest posting: the same visit time, and the same "same visit" rule. The
-- other limits (2 an hour per place, 10 a day, the place's quota) still count
-- posts, whatever visit they describe.
drop function public.post_guest_report(text, boolean, jsonb, text, text, uuid);
create function public.post_guest_report(
  p_place_id text, p_place_open boolean, p_areas jsonb, p_crowd text,
  p_public_note text default null, p_id uuid default null, p_visited_at timestamptz default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  headers jsonb := coalesce(current_setting('request.headers', true), '{}')::jsonb;
  ip text := nullif(btrim(headers ->> 'cf-connecting-ip'), '');
  addr inet;
  v_device text;
  rid uuid := coalesce(p_id, gen_random_uuid());
  v_areas jsonb := case when p_place_open then coalesce(p_areas, '{}') else '{}' end;
  v_visited timestamptz;
begin
  if ip is null then
    raise exception 'Could not post as a guest from here' using errcode = '42501';
  end if;
  begin
    addr := ip::inet;
  exception when others then
    raise exception 'Could not post as a guest from here' using errcode = '42501';
  end;
  if family(addr) = 6 then
    addr := network(set_masklen(addr, 64));
  end if;
  v_device := encode(extensions.digest(host(addr) || (select value from private.settings where key = 'guest_salt'), 'sha256'), 'hex');

  delete from private.guest_posts where created_at < now() - interval '1 day';

  if p_id is not null and exists (select 1 from public.reports where id = p_id) then
    if exists (select 1 from private.guest_posts where report_id = p_id and device = v_device) then
      return p_id;
    end if;
    raise exception 'That report id is taken' using errcode = '23505';
  end if;

  v_visited := private.visit_time(p_visited_at);

  if cardinality(public.place_area_ids(p_place_id)) = 0 then
    raise exception 'Unknown place' using errcode = '23514';
  end if;
  if exists (select 1 from jsonb_object_keys(v_areas) k where not (k = any (public.place_area_ids(p_place_id)))) then
    raise exception 'That place has no such area' using errcode = '23514';
  end if;

  if exists (
    select 1 from private.guest_posts g join public.reports r on r.id = g.report_id
    where g.device = v_device and g.place_id = p_place_id and g.created_at > now() - interval '10 minutes'
      and r.visited_at between v_visited - interval '1 hour' and v_visited + interval '1 hour'
  ) then
    raise exception 'You just posted about this visit' using errcode = 'RR429';
  end if;
  if (select count(*) from private.guest_posts where device = v_device and place_id = p_place_id and created_at > now() - interval '1 hour') >= 2 then
    raise exception 'You''ve posted here twice this hour' using errcode = 'RR429';
  end if;
  if (select count(*) from private.guest_posts where device = v_device) >= 10 then
    raise exception 'That''s a lot of guest reports for one day' using errcode = 'RR429';
  end if;
  if (select count(distinct device) from private.guest_posts
      where place_id = p_place_id and device <> v_device and created_at > now() - interval '1 hour') >= 6
     or (select count(*) from private.guest_posts where place_id = p_place_id and created_at > now() - interval '1 hour') >= 12 then
    raise exception 'Lots of guest reports here this hour; sign in to post' using errcode = 'RR430';
  end if;

  insert into public.reports (id, place_id, place_open, areas, crowd, note, source, visited_at)
  values (rid, p_place_id, p_place_open, v_areas, case when p_place_open then p_crowd end, nullif(btrim(p_public_note), ''), 'guest', v_visited);

  insert into private.guest_posts (report_id, device, place_id) values (rid, v_device, p_place_id);

  return rid;
end;
$$;
-- Guests only, as before (signed-in golfers post through post_report).
revoke execute on function public.post_guest_report(text, boolean, jsonb, text, text, uuid, timestamptz) from public, authenticated;
grant execute on function public.post_guest_report(text, boolean, jsonb, text, text, uuid, timestamptz) to anon;

-- Patterns describe visits: the weekday, part of day and month of the visit.
create or replace function private.rebuild_place_patterns() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_min_reports constant integer := 3;
  v_min_share   constant numeric := 0.6;
  v_places integer;
begin
  delete from public.place_patterns where true;

  with counted as (
    select r.place_id, r.visited_at, r.place_open, r.areas, r.crowd,
           (r.visited_at at time zone 'America/Chicago') as local
    from public.reports r
    where r.hidden_at is null and r.down_votes - r.up_votes < 2
      and not exists (select 1 from public.added_places ap where ap.id = r.place_id and ap.status <> 'approved')
  ),
  slots as (
    select place_id,
           extract(dow from local)::int as weekday,
           case when extract(hour from local) < 12 then 'morning'
                when extract(hour from local) < 17 then 'afternoon'
                else 'evening' end as part,
           crowd
    from counted
    where place_open and crowd is not null
  ),
  slot_levels as (
    select place_id, weekday, part, crowd as level, count(*)::int as n,
           sum(count(*)) over (partition by place_id, weekday, part)::int as total
    from slots group by place_id, weekday, part, crowd
  ),
  crowd_patterns as (
    select place_id,
           jsonb_agg(jsonb_build_object('weekday', weekday, 'part', part, 'level', level, 'count', n, 'total', total)
                     order by n desc, total desc, weekday, part) as crowd
    from slot_levels
    where total >= v_min_reports and n >= v_min_share * total
    group by place_id
  ),
  ratings as (
    select c.place_id, extract(month from c.local)::int as month, a.key as area_id, a.value #>> '{}' as condition
    from counted c, jsonb_each(c.areas) a
    where c.place_open
  ),
  area_levels as (
    select place_id, area_id, month, condition, count(*)::int as n,
           sum(count(*)) over (partition by place_id, area_id, month)::int as total
    from ratings group by place_id, area_id, month, condition
  ),
  area_patterns as (
    select place_id,
           jsonb_agg(jsonb_build_object('areaId', area_id, 'month', month, 'condition', condition, 'count', n, 'total', total)
                     order by month, area_id) as areas
    from area_levels
    where total >= v_min_reports and n >= v_min_share * total
    group by place_id
  ),
  places as (
    select place_id, count(*)::int as reports, min(visited_at) as since from counted group by place_id
  )
  insert into public.place_patterns (place_id, crowd, areas, reports, since, computed_at)
  select p.place_id, coalesce(cp.crowd, '[]'), coalesce(ap.areas, '[]'), p.reports, p.since, now()
  from places p
  left join crowd_patterns cp using (place_id)
  left join area_patterns ap using (place_id);

  get diagnostics v_places = row_count;
  return v_places;
end;
$$;
