-- Barcode data sources: GS1 Thailand is off until the platform administrator switches it on with a permission note.
\set ON_ERROR_STOP on
\set QUIET on

create or replace function t_exec(uid uuid, role_name text, q text) returns bigint language plpgsql as $$
declare n bigint;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  perform set_config('request.jwt.claim.role', role_name, true);
  execute format('set local role %I', role_name);
  execute q;
  get diagnostics n = row_count;
  execute 'reset role';
  return n;
end $$;
create or replace function t_rows(uid uuid, role_name text, q text, expected bigint, label text) returns void language plpgsql as $$
declare n bigint;
begin
  n := t_exec(uid, role_name, q);
  if n is distinct from expected then raise exception 'FAIL % — expected % rows, got %', label, expected, n; end if;
  raise notice 'PASS %', label;
end $$;
create or replace function t_err(uid uuid, role_name text, q text, state text, label text) returns void language plpgsql as $$
begin
  begin
    perform t_exec(uid, role_name, q);
  exception when others then
    if sqlstate = state then raise notice 'PASS %', label; return; end if;
    raise exception 'FAIL % — expected SQLSTATE %, got % (%)', label, state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL % — expected an error (%), none raised', label, state;
end $$;

-- text-returning helper: run a query as a user, store its single value
create table t_out (k text primary key, v text);
create or replace function t_val(uid uuid, role_name text, key_ text, q text) returns void language plpgsql as $$
declare r text;
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), true);
  perform set_config('request.jwt.claim.role', role_name, true);
  execute format('set local role %I', role_name);
  execute q into r;
  execute 'reset role';
  insert into t_out values (key_, r) on conflict (k) do update set v = excluded.v;
end $$;
grant all on t_out to authenticated, service_role;
grant execute on function t_val(uuid, text, text, text) to authenticated, service_role;





insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'platform@example.test', now()),
  ('00000000-0000-0000-0000-0000000000d4', 'owner@example.test', now());
insert into public.platform_admins (user_id) values ('00000000-0000-0000-0000-0000000000a1');

-- ═══ off by default, readable by everybody without a note or a name ═══
select t_rows(null, 'anon', $$select 1 from public.platform_settings where barcode_sources = '{}'::jsonb$$, 1, 'GS1 Thailand is off until switched on');

-- ═══ who may ═══
select t_err('00000000-0000-0000-0000-0000000000d4', 'authenticated', $$select public.set_barcode_source('{"source":"gs1th","on":true,"note":"letter 4 Dec"}')$$, '42501', 'a shop owner cannot switch a source on');
select t_err(null, 'anon', $$select public.platform_barcode_sources()$$, '42501', 'nobody signed out reads the page');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$update public.platform_settings set barcode_sources = '{"gs1th":{"on":true}}' where id$$, '42501', 'even the administrator cannot skip the function (no log line)');

-- ═══ rules ═══
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_barcode_source('{"source":"gs1th","on":true}')$$, '22023', 'switching on needs the permission note');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_barcode_source('{"source":"other","on":true,"note":"whatever"}')$$, '22023', 'an unknown source is refused');
select t_err('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_barcode_source('{"source":"gs1th","on":"yes","note":"letter"}')$$, '22023', 'on must be a boolean');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_barcode_source('{"source":"gs1th","on":true,"note":"GS1 Thailand e-mail 5 Dec"}')$$, 1, 'the administrator switches it on with the note');
select t_rows(null, 'anon', $$select 1 from public.platform_settings where (barcode_sources -> 'gs1th' ->> 'on')::boolean and not (barcode_sources -> 'gs1th' ? 'note')$$, 1, 'on — and the public row holds no note');
select t_rows(null, 'postgres', $$select 1 from public.platform_admin_log where action = 'barcode_source' and actor_email = 'platform@example.test' and detail = 'gs1th on: GS1 Thailand e-mail 5 Dec'$$, 1, 'the log keeps who and the note');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_barcode_source('{"source":"gs1th","on":false}')$$, 1, 'switched off again');
select t_rows('00000000-0000-0000-0000-0000000000a1', 'authenticated', $$select public.set_barcode_source('{"source":"gs1th","on":true}')$$, 1, 'switching back on reuses the last note');
select t_rows(null, 'postgres', $$select 1 from public.platform_admin_log where action = 'barcode_source' and detail = 'gs1th on: GS1 Thailand e-mail 5 Dec'$$, 2, 'the reused note is logged again');
select t_val('00000000-0000-0000-0000-0000000000a1', 'authenticated', 'page', $$select public.platform_barcode_sources()::text$$);
select t_rows(null, 'postgres', $$select 1 from t_out where k = 'page' and (v::jsonb -> 'sources' -> 'gs1th' ->> 'on')::boolean and v::jsonb -> 'last' ->> 'by' = 'platform@example.test'$$, 1, 'the page shows on and the last change');
select t_err(null, 'postgres', $$update public.platform_admin_log set detail = 'x'$$, '42501', 'the log stays append-only');
