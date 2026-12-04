-- Bestie POS · migration 117 · BARCODE DATA SOURCES (owner order 4 Dec 2026: GS1 Thailand as a third source for "Add a stock item").
-- GS1 Thailand's Smart Catalog is read only with GS1 Thailand's permission, so the source is OFF until the platform administrator switches it on and writes
-- down the permission (a short note: who allowed it, when, the letter or e-mail). Stored as data on the single platform_settings row; the barcode function
-- reads it with the service role. The settings row is readable by everybody (brand), so it holds only on / off and the time; the permission note and who
-- changed it live in the append-only platform log. Only set_barcode_source() may change the column (a guard refuses a plain update).

alter table public.platform_settings add column if not exists barcode_sources jsonb not null default '{}'::jsonb;

create or replace function public.barcode_sources_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p) = 'object'
     and not exists (select 1 from jsonb_object_keys(p) k where k not in ('gs1th'))
     and (not (p ? 'gs1th') or (
           jsonb_typeof(p -> 'gs1th') = 'object'
       and jsonb_typeof(p -> 'gs1th' -> 'on') = 'boolean'
       and not exists (select 1 from jsonb_object_keys(p -> 'gs1th') k where k not in ('on', 'at'))));
$$;
alter table public.platform_settings drop constraint if exists platform_settings_barcode_sources_ok;
alter table public.platform_settings add constraint platform_settings_barcode_sources_ok check (public.barcode_sources_ok(barcode_sources));

create or replace function public.platform_settings_barcode_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.barcode_sources is distinct from old.barcode_sources and coalesce(current_setting('bestie.barcode_source', true), '') <> 'on' then
    raise exception 'barcode sources change only through set_barcode_source' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists platform_settings_barcode_guard on public.platform_settings;
create trigger platform_settings_barcode_guard before update of barcode_sources on public.platform_settings
  for each row execute function public.platform_settings_barcode_guard();

alter table public.platform_admin_log drop constraint if exists platform_admin_log_action_check;
alter table public.platform_admin_log add constraint platform_admin_log_action_check
  check (action in ('add', 'remove', 'member_move', 'org_delete', 'user_delete', 'barcode_source'));

-- the platform page: what is switched on, and the last change of each source (who, when, the permission note) from the log
create or replace function public.platform_barcode_sources() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_platform_admin() then raise exception 'barcode sources are for the platform administrator' using errcode = '42501'; end if;
  return jsonb_build_object(
    'sources', coalesce((select s.barcode_sources from public.platform_settings s where s.id), '{}'::jsonb),
    'last', (select jsonb_build_object('by', l.actor_email, 'at', l.created_at, 'detail', l.detail) from public.platform_admin_log l
              where l.action = 'barcode_source' and l.detail like 'gs1th %' order by l.id desc limit 1));
end $$;

-- p = {source: 'gs1th', on: bool, note: text}. Switching ON needs the permission note (5–300 characters; empty = the note of the last switch-on); switching off may say why.
create or replace function public.set_barcode_source(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_source text := p ->> 'source';
  v_on boolean;
  v_note text := btrim(coalesce(p ->> 'note', ''));
  v_old jsonb;
  v_new jsonb;
  v_last text;
  v_email text;
begin
  if not public.is_platform_admin() then raise exception 'barcode sources are for the platform administrator' using errcode = '42501'; end if;
  if v_source is distinct from 'gs1th' then raise exception 'unknown source' using errcode = '22023'; end if;
  if jsonb_typeof(p -> 'on') <> 'boolean' then raise exception 'on must be true or false' using errcode = '22023'; end if;
  v_on := (p ->> 'on')::boolean;
  if length(v_note) > 300 then raise exception 'note too long' using errcode = '22023'; end if;
  select s.barcode_sources into v_old from public.platform_settings s where s.id for update;
  if v_note = '' and v_on then
    -- switching back on may reuse the note of the last switch-on
    select substring(l.detail from ': (.*)$') into v_last from public.platform_admin_log l
     where l.action = 'barcode_source' and l.detail like v_source || ' on: %' order by l.id desc limit 1;
    v_note := coalesce(v_last, '');
  end if;
  if v_on and length(v_note) < 5 then raise exception 'write down who allowed it' using errcode = '22023'; end if;
  select u.email into v_email from auth.users u where u.id = auth.uid();
  v_new := coalesce(v_old, '{}'::jsonb) || jsonb_build_object(v_source, jsonb_build_object('on', v_on, 'at', now()));
  perform set_config('bestie.barcode_source', 'on', true);
  update public.platform_settings set barcode_sources = v_new, updated_by = auth.uid() where id;
  insert into public.platform_admin_log (action, actor_id, actor_email, detail)
  values ('barcode_source', auth.uid(), v_email, left(v_source || ' ' || case when v_on then 'on' else 'off' end || case when v_note <> '' then ': ' || v_note else '' end, 300));
  perform set_config('bestie.barcode_source', '', true);
  return v_new;
end $$;

revoke all on function public.barcode_sources_ok(jsonb), public.platform_settings_barcode_guard(), public.platform_barcode_sources(), public.set_barcode_source(jsonb) from public, anon, authenticated;
grant execute on function public.barcode_sources_ok(jsonb) to authenticated, service_role;
grant execute on function public.platform_barcode_sources(), public.set_barcode_source(jsonb) to authenticated, service_role;
