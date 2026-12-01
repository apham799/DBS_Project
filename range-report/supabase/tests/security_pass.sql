-- Checks the Nov 30 security pass (migrations/20261130000000_security_pass.sql).
-- Run it in the Supabase SQL editor as postgres. It always ends with the error
-- "security_pass: all checks passed", which rolls everything back. Any other
-- error is a failed check. IPs are documentation-only addresses.

do $$
declare
  n int;
  r uuid;
  mine uuid[] := '{}';
begin
  -- 1. The two new tables are read-only for the API roles.
  select count(*) into n from information_schema.role_table_grants
  where table_schema = 'public' and table_name in ('added_places', 'place_patterns')
    and grantee in ('anon', 'authenticated') and privilege_type <> 'SELECT';
  if n <> 0 then raise exception 'FAIL: % write grants left on added_places/place_patterns', n; end if;
  select count(*) into n from information_schema.column_privileges
  where table_schema = 'public' and table_name = 'added_places' and grantee in ('anon', 'authenticated')
    and (privilege_type <> 'SELECT' or column_name = 'requested_by');
  if n <> 0 then raise exception 'FAIL: added_places has % non-select or requested_by column grants', n; end if;

  -- Start from a quiet hour at Diversey.
  delete from private.guest_posts where place_id = 'diversey';

  -- 2. One guest device: 2 reports per place an hour, then refused.
  perform set_config('request.jwt.claims', '{"role": "anon"}', true);
  perform set_config('request.headers', '{"cf-connecting-ip": "203.0.113.9"}', true);
  for i in 1..2 loop
    execute 'set local role anon';
    r := public.post_guest_report('diversey', true, '{"range": "good"}', 'quiet', null, null);
    mine := mine || r;
    execute 'reset role';
    -- Move it 15 minutes back, past the 10-minute gap.
    update private.guest_posts set created_at = now() - interval '15 minutes' * (3 - i) where report_id = r;
  end loop;
  execute 'set local role anon';
  begin
    perform public.post_guest_report('diversey', true, '{"range": "good"}', 'quiet', null, null);
    raise exception 'FAIL: one device posted 3 times at a place in an hour';
  exception when sqlstate 'RR429' then null;
  end;
  -- Another place is still fine for that device.
  perform public.post_guest_report('harborside', true, '{}', null, null, null);
  execute 'reset role';

  -- 3. X-Forwarded-For alone (which the browser controls) isn't a device.
  perform set_config('request.headers', '{"x-forwarded-for": "198.51.100.7"}', true);
  execute 'set local role anon';
  begin
    perform public.post_guest_report('diversey', true, '{}', null, null, null);
    raise exception 'FAIL: posted with only X-Forwarded-For';
  exception when insufficient_privilege then null;
  end;
  -- Nor is a header that isn't an address.
  perform set_config('request.headers', '{"cf-connecting-ip": "not-an-ip"}', true);
  begin
    perform public.post_guest_report('diversey', true, '{}', null, null, null);
    raise exception 'FAIL: posted with a malformed address';
  exception when insufficient_privilege then null;
  end;
  execute 'reset role';

  -- 4. IPv6: addresses in one /64 are one device.
  delete from private.guest_posts where place_id = 'jackson-park';
  perform set_config('request.headers', '{"cf-connecting-ip": "2001:db8:1:2::1"}', true);
  execute 'set local role anon';
  r := public.post_guest_report('jackson-park', true, '{}', null, null, null);
  execute 'reset role';
  update private.guest_posts set created_at = now() - interval '15 minutes' where report_id = r;
  perform set_config('request.headers', '{"cf-connecting-ip": "2001:db8:1:2:aaaa::9"}', true);
  execute 'set local role anon';
  r := public.post_guest_report('jackson-park', true, '{}', null, null, null);
  execute 'reset role';
  update private.guest_posts set created_at = now() - interval '15 minutes' where report_id = r;
  perform set_config('request.headers', '{"cf-connecting-ip": "2001:db8:1:2:ffff::5"}', true);
  execute 'set local role anon';
  begin
    perform public.post_guest_report('jackson-park', true, '{}', null, null, null);
    raise exception 'FAIL: a new address in the same /64 counted as a new device';
  exception when sqlstate 'RR429' then null;
  end;
  -- A different /64 is a different device.
  perform set_config('request.headers', '{"cf-connecting-ip": "2001:db8:1:3::1"}', true);
  perform public.post_guest_report('jackson-park', true, '{}', null, null, null);
  execute 'reset role';

  -- 5. A place's guest quota counts devices: 6 other devices this hour → sign in.
  delete from private.guest_posts where place_id = 'cog-hill';
  for i in 1..6 loop
    perform set_config('request.headers', format('{"cf-connecting-ip": "192.0.2.%s"}', i), true);
    execute 'set local role anon';
    perform public.post_guest_report('cog-hill', true, '{}', null, null, null);
    execute 'reset role';
  end loop;
  perform set_config('request.headers', '{"cf-connecting-ip": "192.0.2.50"}', true);
  execute 'set local role anon';
  begin
    perform public.post_guest_report('cog-hill', true, '{}', null, null, null);
    raise exception 'FAIL: a 7th device posted at a place in one hour';
  exception when sqlstate 'RR430' then null;
  end;
  execute 'reset role';

  -- 6. Old device hashes are cleared on a schedule, not only when someone posts.
  select count(*) into n from cron.job
  where jobname = 'forget-guest-devices' and command ilike '%delete from private.guest_posts%interval ''1 day''%';
  if n <> 1 then raise exception 'FAIL: no forget-guest-devices job'; end if;

  raise exception 'security_pass: all checks passed';
end;
$$;
