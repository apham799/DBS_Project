-- Security pass (docs/security-pass.md), Nov 30.

-- 1. Two tables added this week kept Supabase's default grants: anon and
--    authenticated could INSERT, UPDATE, DELETE and TRUNCATE them. RLS stopped
--    the writes (no write policies), but TRUNCATE isn't covered by RLS, and one
--    careless write policy later would let a golfer approve their own request.
--    Read-only, like every other table.
revoke all on public.added_places, public.place_patterns from anon, authenticated;
grant select (id, name, neighborhood, address, lat, lon, kind, areas, hours, hours_note, website, status, admin_note, created_at, decided_at)
  on public.added_places to anon, authenticated;
grant select on public.place_patterns to anon, authenticated;

-- 2. Guest posting.
--    - The device is only the address Cloudflare saw (cf-connecting-ip). The
--      X-Forwarded-For fallback is gone: the browser controls that header, so
--      each request could have claimed a new device.
--    - An IPv6 device is its /64 (one home or phone network), not the full
--      address, which can be changed freely within it.
--    - One device: 2 reports per place an hour (and 10 minutes apart), 10 a day.
--    - A place's guest quota counts devices, not reports: once 6 other devices
--      have posted there this hour, guests are asked to sign in, so one device
--      can't use up the quota and lock out other guests. 12 guest reports per
--      place per hour is the overall cap.
create or replace function public.post_guest_report(
  p_place_id text, p_place_open boolean, p_areas jsonb, p_crowd text,
  p_public_note text default null, p_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  headers jsonb := coalesce(current_setting('request.headers', true), '{}')::jsonb;
  ip text := nullif(btrim(headers ->> 'cf-connecting-ip'), '');
  addr inet;
  v_device text;
  rid uuid := coalesce(p_id, gen_random_uuid());
  v_areas jsonb := case when p_place_open then coalesce(p_areas, '{}') else '{}' end;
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

  if cardinality(public.place_area_ids(p_place_id)) = 0 then
    raise exception 'Unknown place' using errcode = '23514';
  end if;
  if exists (select 1 from jsonb_object_keys(v_areas) k where not (k = any (public.place_area_ids(p_place_id)))) then
    raise exception 'That place has no such area' using errcode = '23514';
  end if;

  if exists (select 1 from private.guest_posts where device = v_device and place_id = p_place_id and created_at > now() - interval '10 minutes') then
    raise exception 'You posted here a few minutes ago' using errcode = 'RR429';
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

  insert into public.reports (id, place_id, place_open, areas, crowd, note, source)
  values (rid, p_place_id, p_place_open, v_areas, case when p_place_open then p_crowd end, nullif(btrim(p_public_note), ''), 'guest');

  insert into private.guest_posts (report_id, device, place_id) values (rid, v_device, p_place_id);

  return rid;
end;
$$;

-- 3. Guest device hashes were deleted only when another guest posted, so with
--    no new guest posts they stayed past the promised day. Now a job clears
--    them every 15 minutes, whether or not anyone posts.
select cron.schedule('forget-guest-devices', '*/15 * * * *',
  $$delete from private.guest_posts where created_at < now() - interval '1 day'$$);
