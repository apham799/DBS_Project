-- Checks visit times (migrations/20261201000000_visit_time.sql). Run it in the
-- Supabase SQL editor as postgres. It always ends with the error
-- "visit_time: all checks passed", which rolls everything back. Any other
-- error is a failed check.

do $$
declare
  n int;
  r uuid;
  t timestamptz;
begin
  -- A golfer logs yesterday's visit and today's, back to back, at one place.
  perform set_config('request.jwt.claims', '{"sub": "test-visit-golfer", "role": "authenticated"}', true);
  execute 'set local role authenticated';
  r := public.post_report('diversey', true, '{"range": "good"}', 'quiet', null, 'no', 'Yesterday evening', null, now() - interval '1 day');
  select visited_at into t from public.reports where id = r;
  if t > now() - interval '23 hours' then raise exception 'FAIL: the visit time wasn''t kept (%)', t; end if;
  r := public.post_report('diversey', true, '{"range": "limited"}', 'busy', null, 'no', null, null, null);
  select visited_at into t from public.reports where id = r;
  if t < now() - interval '1 minute' then raise exception 'FAIL: no visit time should mean now'; end if;

  -- The same visit posted twice within 10 minutes is still refused.
  begin
    perform public.post_report('diversey', true, '{"range": "good"}', null, null, 'no', null, null, now() - interval '20 minutes');
    raise exception 'FAIL: the same visit was posted twice';
  exception when sqlstate 'RR429' then null;
  end;

  -- A visit in the future, or over 7 days back, is refused.
  begin
    perform public.post_report('harborside', false, '{}', null, null, 'no', null, null, now() + interval '1 hour');
    raise exception 'FAIL: a future visit was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.post_report('harborside', false, '{}', null, null, 'no', null, null, now() - interval '8 days');
    raise exception 'FAIL: a visit over 7 days back was accepted';
  exception when invalid_parameter_value then null;
  end;
  execute 'reset role';

  -- Guests: yesterday and today back to back works; the same visit twice doesn't.
  delete from private.guest_posts where place_id = 'jackson-park';
  perform set_config('request.jwt.claims', '{"role": "anon"}', true);
  perform set_config('request.headers', '{"cf-connecting-ip": "203.0.113.77"}', true);
  execute 'set local role anon';
  perform public.post_guest_report('jackson-park', true, '{}', 'quiet', null, null, now() - interval '1 day');
  perform public.post_guest_report('jackson-park', true, '{}', 'quiet', null, null, null);
  begin
    perform public.post_guest_report('jackson-park', true, '{}', null, null, null, now() - interval '5 minutes');
    raise exception 'FAIL: a guest posted the same visit twice';
  exception when sqlstate 'RR429' then null;
  end;
  execute 'reset role';

  -- Signed-in golfers still can't call the guest function.
  select count(*) into n from information_schema.routine_privileges
  where routine_schema = 'public' and routine_name = 'post_guest_report' and grantee = 'authenticated';
  if n <> 0 then raise exception 'FAIL: authenticated can call post_guest_report'; end if;

  -- Every report has a visit time no later than its posting time.
  select count(*) into n from public.reports where visited_at is null or visited_at > created_at + interval '5 minutes';
  if n <> 0 then raise exception 'FAIL: % reports with a bad visit time', n; end if;

  raise exception 'visit_time: all checks passed';
end;
$$;
