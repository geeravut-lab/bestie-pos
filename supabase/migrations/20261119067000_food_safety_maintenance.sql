-- Bestie POS · migration 112 · Food-safety checklists and an equipment maintenance log (restaurant ops; follows the fridge log of
-- migration 106).
--
--  1. FOOD-SAFETY CHECKLISTS (module `food.safety`, plan basic, off by default; page /food-safety). A checklist is DATA per shop
--     (`food_safety_templates` + `food_safety_items`): when it is due (at opening / at closing / once a day / once a week / every N
--     hours inside a window, all Bangkok time, with a grace period), which role does it (anyone / kitchen / front of house /
--     manager) and its items: yes-no, a number with an allowed range and a unit (°C, ppm, %, minutes; whole TENTHS so nothing is a
--     float: 75 °C = 750), a text, or a photo. Eight ready-made Thai checklists can be added in one tap (opening, closing, receiving
--     fresh goods with temperatures, toilet cleaning, kitchen cleaning, hot food temperatures, dishwashing, staff hygiene), with the
--     limits of common practice: chilled ≤ 5 °C and frozen ≤ −18 °C (Department of Health notification B.E. 2561), core temperature
--     of cooked food ≥ 75 °C, hot holding ≥ 63 °C (FDA Food Code), dishwasher final rinse ≥ 82 °C, chlorine soak 50–100 ppm.
--     A due time is a SLOT; staff fill a RUN for a slot (one per slot) or an extra run. Every failed item (a "no", a number out of
--     range) needs a corrective action from a closed list and a note. Runs and their answers are append-only. A failed CRITICAL item
--     tells the managers at once; a slot nobody filled by its due time + grace tells the managers once (the notification tick).
--     Photos (≤ 256 KB, first bytes checked) are kept 13 months for the inspector, then erased by the hourly tidy.
--  2. EQUIPMENT MAINTENANCE LOG (module `equipment.maint`, plan basic, off by default; page /equipment). A register of equipment
--     (kind, area, brand, model, serial, bought on, warranty until, vendor / technician contact, optional link to a fridge of the
--     fridge log), service PLANS (a task every N days or every N months; last done → next due), service RECORDS (append-only: date,
--     planned / repair / inspection, done by a staff member or a technician, cost in satang, parts, note, photo of the bill) and
--     BREAKDOWN reports from staff (open → in repair → fixed; the managers are told, urgent when the reporter says so). The 06:00
--     tick tells the managers once per due date when a plan becomes due. The month's maintenance cost can be POSTED as one one-off
--     shop expense (category repairs) to the daily P&L by a person pressing a button; each service record is posted at most once.
-- Money is integer satang; numbers are integer tenths.

-- ══ 0 · the two modules ═══════════════════════════════════════════════════════════════════════════════
do $$
declare r record; src text; dst text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'stores_check_modules' loop
    src := pg_get_functiondef(r.oid);
    dst := regexp_replace(src, $a$'fridge\.log'$a$, $a$'fridge.log','food.safety','equipment.maint'$a$);
    if dst = src then raise exception 'migration 112: stores_check_modules not changed'; end if;
    execute dst;
  end loop;
end $$;

-- registry:food.safety profiles= plan=basic,pro,resort depends=
create or replace function public.food_safety_enabled(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not public.module_killed('food.safety') and exists (
    select 1 from public.stores s where s.id = p_store and s.deleted_at is null
       and coalesce((s.module_overrides ->> 'food.safety')::boolean, false))
$$;
-- registry:equipment.maint profiles= plan=basic,pro,resort depends=
create or replace function public.equipment_enabled(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not public.module_killed('equipment.maint') and exists (
    select 1 from public.stores s where s.id = p_store and s.deleted_at is null
       and coalesce((s.module_overrides ->> 'equipment.maint')::boolean, false))
$$;
revoke all on function public.food_safety_enabled(uuid), public.equipment_enabled(uuid) from public, anon;
grant execute on function public.food_safety_enabled(uuid), public.equipment_enabled(uuid) to authenticated, service_role;
insert into public.platform_flag_enforced (module_id) values ('food.safety'), ('equipment.maint') on conflict do nothing;

-- a photo sent as { mime, data (base64) }: JPEG / PNG / WebP up to 256 KB, checked by its first bytes → the bytes (null = no photo)
create or replace function public.ops_photo_bytes(p jsonb) returns bytea
language plpgsql immutable set search_path = '' as $$
declare v_mime text; v bytea;
begin
  if p is null or jsonb_typeof(p) <> 'object' then return null; end if;
  v_mime := p ->> 'mime';
  begin
    v := decode(p ->> 'data', 'base64');
  exception when others then
    raise exception 'the photo is not readable' using errcode = '22023';
  end;
  if v is null or v_mime is null or v_mime not in ('image/jpeg', 'image/png', 'image/webp') or octet_length(v) not between 100 and 262144
     or not (   (v_mime = 'image/jpeg' and substring(v from 1 for 3) = '\xffd8ff'::bytea)
             or (v_mime = 'image/png' and substring(v from 1 for 8) = '\x89504e470d0a1a0a'::bytea)
             or (v_mime = 'image/webp' and substring(v from 1 for 4) = '\x52494646'::bytea and substring(v from 9 for 4) = '\x57454250'::bytea)) then
    raise exception 'a JPEG, PNG or WebP photo up to 256 KB' using errcode = '22023';
  end if;
  return v;
end $$;
revoke all on function public.ops_photo_bytes(jsonb) from public, anon, authenticated;

-- ══ 1 · FOOD-SAFETY CHECKLISTS ═══════════════════════════════════════════════════════════════════════
create table public.food_safety_templates (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  name        text not null check (length(btrim(name)) between 1 and 80),
  name_en     text check (name_en is null or length(btrim(name_en)) between 1 and 80),
  schedule    text not null check (schedule in ('opening', 'closing', 'daily', 'weekly', 'every_hours')),
  due_time    time not null default '10:00',          -- opening / closing / daily / weekly (Bangkok)
  weekday     smallint check (weekday between 1 and 7),               -- weekly: ISO weekday, 1 = Monday
  every_hours smallint check (every_hours between 1 and 12),          -- every_hours: slots from_time, from_time + N h, … ≤ to_time
  from_time   time,
  to_time     time,
  grace_min   integer not null default 30 check (grace_min between 0 and 240),
  role        text not null default 'any' check (role in ('any', 'kitchen', 'front', 'manager')),
  preset      text check (preset is null or preset ~ '^[a-z_]{2,30}$'),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check ((schedule = 'weekly') = (weekday is not null)),
  check ((schedule = 'every_hours') = (every_hours is not null and from_time is not null and to_time is not null)),
  check (from_time is null or to_time is null or from_time < to_time)
);
create index food_safety_templates_store_idx on public.food_safety_templates (store_id);
create table public.food_safety_items (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  template_id uuid not null references public.food_safety_templates (id) on delete cascade,
  pos         integer not null default 0,
  kind        text not null check (kind in ('yesno', 'number', 'text', 'photo')),
  label       text not null check (length(btrim(label)) between 1 and 160),
  label_en    text check (label_en is null or length(btrim(label_en)) between 1 and 160),
  unit        text check (unit is null or unit in ('c', 'ppm', 'pct', 'min', 'other')),
  min_v       integer check (min_v between -100000 and 1000000),     -- tenths of the unit
  max_v       integer check (max_v between -100000 and 1000000),
  critical    boolean not null default false,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  check ((kind = 'number') = (unit is not null)),
  check (kind = 'number' or (min_v is null and max_v is null)),
  check (kind <> 'number' or min_v is not null or max_v is not null),
  check (min_v is null or max_v is null or min_v < max_v)
);
create index food_safety_items_template_idx on public.food_safety_items (template_id, pos);
create table public.food_safety_runs (
  id              uuid primary key,                       -- the client's id: a replay returns the first answer
  org_id          uuid not null references public.orgs (id) on delete cascade,
  store_id        uuid not null references public.stores (id) on delete cascade,
  template_id     uuid not null references public.food_safety_templates (id) on delete cascade,
  template_name   text not null,
  slot_at         timestamptz,                            -- the due time it was filled for (null = an extra check)
  on_time         boolean,                                -- null for an extra check
  failed          integer not null default 0 check (failed >= 0),
  critical_failed integer not null default 0 check (critical_failed >= 0),
  note            text check (note is null or length(note) <= 300),
  staff_id        uuid references public.staff (id) on delete set null,
  created_by      uuid,
  created_at      timestamptz not null default now()
);
create unique index food_safety_runs_slot_uidx on public.food_safety_runs (template_id, slot_at) where slot_at is not null;
create index food_safety_runs_store_idx on public.food_safety_runs (store_id, created_at desc);
create table public.food_safety_answers (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  run_id      uuid not null references public.food_safety_runs (id) on delete cascade deferrable initially deferred,  -- answers first, then the run with its counts
  item_id     uuid not null references public.food_safety_items (id) on delete cascade,
  pos         integer not null,
  kind        text not null,
  label       text not null,
  label_en    text,
  unit        text,
  min_v       integer,
  max_v       integer,
  critical    boolean not null,
  yes         boolean,
  value_v     integer,
  text_v      text check (text_v is null or length(text_v) <= 300),
  passed      boolean not null,
  action      text check (action is null or action in ('redo', 'discard', 'moved', 'cleaned', 'repair', 'told_manager', 'other')),
  action_note text check (action_note is null or length(action_note) <= 300),
  has_photo   boolean not null default false,
  check (passed or (action is not null and action_note is not null))
);
create index food_safety_answers_run_idx on public.food_safety_answers (run_id, pos);
-- the photo bytes: no grant, read through a function, erased after 13 months
create table public.food_safety_photos (
  answer_id  uuid primary key references public.food_safety_answers (id) on delete cascade,
  store_id   uuid not null references public.stores (id) on delete cascade,
  mime       text not null,
  data       bytea not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '13 months'
);
-- a slot nobody filled: told once
create table public.food_safety_late (
  template_id uuid not null references public.food_safety_templates (id) on delete cascade,
  slot_at     timestamptz not null,
  notified_at timestamptz not null default now(),
  primary key (template_id, slot_at)
);
alter table public.food_safety_templates enable row level security;
alter table public.food_safety_items enable row level security;
alter table public.food_safety_runs enable row level security;
alter table public.food_safety_answers enable row level security;
alter table public.food_safety_photos enable row level security;
alter table public.food_safety_late enable row level security;
create policy food_safety_templates_read on public.food_safety_templates for select to authenticated using (public.can_access_store(org_id, store_id));
create policy food_safety_items_read on public.food_safety_items for select to authenticated using (public.can_access_store(org_id, store_id));
create policy food_safety_runs_read on public.food_safety_runs for select to authenticated using (public.can_access_store(org_id, store_id));
create policy food_safety_answers_read on public.food_safety_answers for select to authenticated using (public.can_access_store(org_id, store_id));
revoke all on public.food_safety_templates, public.food_safety_items, public.food_safety_runs, public.food_safety_answers,
  public.food_safety_photos, public.food_safety_late from anon, authenticated;
grant select on public.food_safety_templates, public.food_safety_items, public.food_safety_runs, public.food_safety_answers to authenticated;
create trigger food_safety_templates_live after insert or update on public.food_safety_templates for each row execute function public.live_ping_row('store:{store_id}');
create trigger food_safety_runs_live after insert on public.food_safety_runs for each row execute function public.live_ping_row('store:{store_id}');

-- runs and answers are history (only a deleted staff member's reference may become empty)
create or replace function public.food_safety_history_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and tg_table_name = 'food_safety_runs' then
    if to_jsonb(new) ->> 'staff_id' is null and (to_jsonb(new) - 'staff_id') = (to_jsonb(old) - 'staff_id') then
      return new;
    end if;
  end if;
  raise exception 'food-safety records are history' using errcode = '23514';
end $$;
create trigger food_safety_runs_guard_trg before update or delete on public.food_safety_runs for each row execute function public.food_safety_history_guard();
create trigger food_safety_answers_guard_trg before update or delete on public.food_safety_answers for each row execute function public.food_safety_history_guard();

-- who fills checklists: anyone working in the shop (kitchen, front of house, stock, managers, the owner)
create or replace function public.fs_can_log(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null and public.can_access_store(s.org_id, s.id)
                    and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'kds.use') or public.has_permission(s.org_id, 'order.create')
                         or public.has_permission(s.org_id, 'stock.manage') or public.has_permission(s.org_id, 'stock.view')
                         or public.has_permission(s.org_id, 'report.view')))
$$;
-- who sets checklists up and reads the record: the owner, stock managers and report readers (managers)
create or replace function public.fs_can_manage(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null and public.can_access_store(s.org_id, s.id)
                    and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'stock.manage') or public.has_permission(s.org_id, 'report.view')))
$$;
-- may this person fill a checklist meant for that role?
create or replace function public.fs_role_ok(p_store uuid, p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null and public.can_access_store(s.org_id, s.id)
    and (public.fs_can_manage(s.id)
         or (p_role = 'any' and public.fs_can_log(s.id))
         or (p_role = 'kitchen' and (public.has_permission(s.org_id, 'kds.use') or public.has_permission(s.org_id, 'stock.view')
                                     or public.has_permission(s.org_id, 'stock.manage')))
         or (p_role = 'front' and public.has_permission(s.org_id, 'order.create'))))
$$;
revoke all on function public.fs_can_log(uuid), public.fs_can_manage(uuid), public.fs_role_ok(uuid, text) from public, anon;
grant execute on function public.fs_can_log(uuid), public.fs_can_manage(uuid), public.fs_role_ok(uuid, text) to authenticated, service_role;

-- the due times of one checklist on one Bangkok day
create or replace function public.fs_slots(t public.food_safety_templates, p_day date) returns setof timestamptz
language sql stable set search_path = '' as $$
  select (p_day + t.due_time) at time zone 'Asia/Bangkok'
   where t.schedule in ('opening', 'closing', 'daily') or (t.schedule = 'weekly' and extract(isodow from p_day) = t.weekday)
  union all
  select g at time zone 'Asia/Bangkok'
    from generate_series(p_day + t.from_time, p_day + t.to_time, make_interval(hours => t.every_hours)) g
   where t.schedule = 'every_hours'
$$;
revoke all on function public.fs_slots(public.food_safety_templates, date) from public, anon;
grant execute on function public.fs_slots(public.food_safety_templates, date) to authenticated, service_role;

-- p = { store_id, id?, name, name_en?, schedule, due_time?, weekday?, every_hours?, from_time?, to_time?, grace_min?, role?, active?,
--       preset?, items: [{ id?, kind, label, label_en?, unit?, min_v?, max_v?, critical? }] } → the checklist id.
-- Items in the list are kept in that order; an item left out is retired (answers keep their own copy of it).
create or replace function public.save_food_safety_template(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_id uuid := nullif(p ->> 'id', '')::uuid; it jsonb; i integer := 0; v_item uuid; v_keep uuid[] := '{}';
        v_sched text := p ->> 'schedule';
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.fs_can_manage(s.id) then raise exception 'checklists are set up by the owner or a manager' using errcode = '42501'; end if;
  if not public.food_safety_enabled(s.id) then raise exception 'food-safety checklists are off in this shop' using errcode = '0A000'; end if;
  if jsonb_typeof(p -> 'items') <> 'array' or jsonb_array_length(p -> 'items') not between 1 and 40 then
    raise exception 'a checklist has 1 to 40 items' using errcode = '22023';
  end if;
  begin
    if v_id is null then
      insert into public.food_safety_templates (org_id, store_id, name, name_en, schedule, due_time, weekday, every_hours, from_time, to_time,
                                                grace_min, role, preset, active)
      values (s.org_id, s.id, btrim(p ->> 'name'), nullif(btrim(coalesce(p ->> 'name_en', '')), ''), v_sched,
              coalesce((p ->> 'due_time')::time, '10:00'),
              case when v_sched = 'weekly' then (p ->> 'weekday')::smallint end,
              case when v_sched = 'every_hours' then (p ->> 'every_hours')::smallint end,
              case when v_sched = 'every_hours' then (p ->> 'from_time')::time end,
              case when v_sched = 'every_hours' then (p ->> 'to_time')::time end,
              coalesce((p ->> 'grace_min')::integer, 30), coalesce(p ->> 'role', 'any'), nullif(p ->> 'preset', ''),
              coalesce((p ->> 'active')::boolean, true))
      returning id into v_id;
    else
      update public.food_safety_templates set name = btrim(p ->> 'name'), name_en = nullif(btrim(coalesce(p ->> 'name_en', '')), ''),
             schedule = v_sched, due_time = coalesce((p ->> 'due_time')::time, due_time),
             weekday = case when v_sched = 'weekly' then (p ->> 'weekday')::smallint end,
             every_hours = case when v_sched = 'every_hours' then (p ->> 'every_hours')::smallint end,
             from_time = case when v_sched = 'every_hours' then (p ->> 'from_time')::time end,
             to_time = case when v_sched = 'every_hours' then (p ->> 'to_time')::time end,
             grace_min = coalesce((p ->> 'grace_min')::integer, grace_min), role = coalesce(p ->> 'role', role),
             active = coalesce((p ->> 'active')::boolean, active), updated_at = now()
       where id = v_id and store_id = s.id;
      if not found then raise exception 'unknown checklist' using errcode = '22023'; end if;
    end if;
    for it in select * from jsonb_array_elements(p -> 'items') loop
      v_item := nullif(it ->> 'id', '')::uuid;
      if v_item is not null then
        update public.food_safety_items set pos = i, kind = it ->> 'kind', label = btrim(it ->> 'label'),
               label_en = nullif(btrim(coalesce(it ->> 'label_en', '')), ''), unit = nullif(it ->> 'unit', ''),
               min_v = (it ->> 'min_v')::integer, max_v = (it ->> 'max_v')::integer, critical = coalesce((it ->> 'critical')::boolean, false),
               active = true
         where id = v_item and template_id = v_id;
        if not found then raise exception 'unknown checklist item' using errcode = '22023'; end if;
      else
        insert into public.food_safety_items (org_id, store_id, template_id, pos, kind, label, label_en, unit, min_v, max_v, critical)
        values (s.org_id, s.id, v_id, i, it ->> 'kind', btrim(it ->> 'label'), nullif(btrim(coalesce(it ->> 'label_en', '')), ''),
                nullif(it ->> 'unit', ''), (it ->> 'min_v')::integer, (it ->> 'max_v')::integer, coalesce((it ->> 'critical')::boolean, false))
        returning id into v_item;
      end if;
      v_keep := v_keep || v_item;
      i := i + 1;
    end loop;
  exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
    raise exception 'the checklist settings are not valid' using errcode = '22023';
  end;
  update public.food_safety_items set active = false where template_id = v_id and not (id = any (v_keep)) and active;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'food_safety_templates', v_id::text,
    jsonb_build_object('schedule', v_sched, 'items', jsonb_array_length(p -> 'items'), 'active', p -> 'active'), 'db');
  return v_id;
end $$;

-- the ready-made checklists (data; the shop may change every one of them after adding it)
create or replace function public.food_safety_presets() returns jsonb
language sql immutable set search_path = '' as $$
  select $j$[
  {"preset": "opening", "name": "เปิดร้าน", "name_en": "Opening checks", "schedule": "opening", "due_time": "10:00", "grace_min": 30, "role": "any", "items": [
    {"kind": "yesno", "label": "พนักงานล้างมือ แต่งกายสะอาด สวมผ้ากันเปื้อนและหมวก/เน็ตคลุมผม", "label_en": "Staff washed hands, clean clothes, apron and hair covered"},
    {"kind": "yesno", "label": "พื้นที่เตรียมอาหารสะอาด ไม่มีสัตว์และแมลง", "label_en": "Food preparation area clean, no pests", "critical": true},
    {"kind": "number", "label": "อุณหภูมิตู้เย็น (ไม่เกิน 5 °C)", "label_en": "Fridge temperature (5 °C or below)", "unit": "c", "max_v": 50, "critical": true},
    {"kind": "number", "label": "อุณหภูมิตู้แช่แข็ง (ไม่เกิน −18 °C)", "label_en": "Freezer temperature (−18 °C or below)", "unit": "c", "max_v": -180, "critical": true},
    {"kind": "yesno", "label": "อ่างล้างมือมีสบู่และกระดาษเช็ดมือ", "label_en": "Hand basin has soap and paper towels"},
    {"kind": "yesno", "label": "ตรวจวันหมดอายุของวัตถุดิบที่จะใช้วันนี้แล้ว", "label_en": "Use-by dates of today's ingredients checked"}]},
  {"preset": "closing", "name": "ปิดร้าน", "name_en": "Closing checks", "schedule": "closing", "due_time": "22:00", "grace_min": 60, "role": "any", "items": [
    {"kind": "yesno", "label": "อาหารที่เหลือเก็บเข้าตู้เย็นภายใน 2 ชั่วโมง ปิดฝาและติดวันที่", "label_en": "Leftovers chilled within 2 hours, covered and dated", "critical": true},
    {"kind": "yesno", "label": "ล้างเขียง มีด และพื้นผิวสัมผัสอาหาร", "label_en": "Chopping boards, knives and food surfaces cleaned"},
    {"kind": "yesno", "label": "ทิ้งขยะและล้างถังขยะ", "label_en": "Rubbish out and bins cleaned"},
    {"kind": "yesno", "label": "ปิดแก๊ส ไฟ และเครื่องใช้ไฟฟ้าที่ไม่ใช้", "label_en": "Gas, lights and unused appliances off", "critical": true},
    {"kind": "number", "label": "อุณหภูมิตู้เย็นก่อนปิดร้าน (ไม่เกิน 5 °C)", "label_en": "Fridge temperature at closing (5 °C or below)", "unit": "c", "max_v": 50}]},
  {"preset": "receiving", "name": "รับของสดและวัดอุณหภูมิ", "name_en": "Receiving fresh goods", "schedule": "daily", "due_time": "09:00", "grace_min": 60, "role": "kitchen", "items": [
    {"kind": "number", "label": "อุณหภูมิของแช่เย็นตอนรับ (ไม่เกิน 5 °C)", "label_en": "Chilled goods on arrival (5 °C or below)", "unit": "c", "max_v": 50, "critical": true},
    {"kind": "number", "label": "อุณหภูมิของแช่แข็งตอนรับ (ไม่เกิน −18 °C)", "label_en": "Frozen goods on arrival (−18 °C or below)", "unit": "c", "max_v": -180, "critical": true},
    {"kind": "yesno", "label": "บรรจุภัณฑ์ไม่ฉีกขาด ไม่บวม ไม่รั่ว", "label_en": "Packaging intact, not swollen or leaking"},
    {"kind": "yesno", "label": "เนื้อสัตว์และอาหารทะเลสี กลิ่น ปกติ", "label_en": "Meat and seafood look and smell normal", "critical": true},
    {"kind": "yesno", "label": "มีฉลากและวันหมดอายุครบ", "label_en": "Labels and use-by dates present"},
    {"kind": "photo", "label": "รูปใบส่งของหรือสินค้าที่รับ", "label_en": "Photo of the delivery note or the goods"}]},
  {"preset": "toilet", "name": "ทำความสะอาดห้องน้ำ", "name_en": "Toilet cleaning", "schedule": "every_hours", "every_hours": 2, "from_time": "10:00", "to_time": "22:00", "grace_min": 30, "role": "front", "items": [
    {"kind": "yesno", "label": "พื้น โถส้วม และอ่างล้างมือสะอาด", "label_en": "Floor, toilet and basin clean"},
    {"kind": "yesno", "label": "มีสบู่ กระดาษชำระ และกระดาษเช็ดมือพอ", "label_en": "Soap, toilet paper and towels stocked"},
    {"kind": "yesno", "label": "ไม่มีกลิ่น ถังขยะไม่ล้น", "label_en": "No smell, bin not overflowing"}]},
  {"preset": "kitchen_clean", "name": "ทำความสะอาดครัว", "name_en": "Kitchen cleaning", "schedule": "daily", "due_time": "15:00", "grace_min": 60, "role": "kitchen", "items": [
    {"kind": "yesno", "label": "เตาและฮูดดูดควันสะอาด ไม่มีคราบไขมัน", "label_en": "Stoves and extractor hood free of grease"},
    {"kind": "yesno", "label": "พื้นครัวและท่อระบายน้ำสะอาด", "label_en": "Kitchen floor and drains clean"},
    {"kind": "yesno", "label": "ตักไขมันออกจากบ่อดักไขมัน", "label_en": "Grease trap emptied"},
    {"kind": "yesno", "label": "ภาชนะและวัตถุดิบวางสูงจากพื้นอย่างน้อย 60 ซม.", "label_en": "Utensils and food stored at least 60 cm above the floor"},
    {"kind": "yesno", "label": "ไม่พบร่องรอยสัตว์และแมลง", "label_en": "No sign of pests"}]},
  {"preset": "hot_food", "name": "อุณหภูมิอาหารร้อน", "name_en": "Hot food temperatures", "schedule": "every_hours", "every_hours": 2, "from_time": "11:00", "to_time": "21:00", "grace_min": 30, "role": "kitchen", "items": [
    {"kind": "text", "label": "เมนูที่วัด", "label_en": "Dish measured"},
    {"kind": "number", "label": "อุณหภูมิใจกลางอาหารที่ปรุงสุก (อย่างน้อย 75 °C)", "label_en": "Core temperature of cooked food (75 °C or above)", "unit": "c", "min_v": 750, "critical": true},
    {"kind": "number", "label": "อุณหภูมิอาหารในตู้อุ่นหรือบนไลน์ (อย่างน้อย 63 °C)", "label_en": "Hot holding temperature (63 °C or above)", "unit": "c", "min_v": 630, "critical": true}]},
  {"preset": "dishwashing", "name": "ล้างจาน", "name_en": "Dishwashing", "schedule": "daily", "due_time": "14:00", "grace_min": 60, "role": "kitchen", "items": [
    {"kind": "number", "label": "อุณหภูมิน้ำล้างขั้นสุดท้ายของเครื่องล้างจาน (อย่างน้อย 82 °C)", "label_en": "Dishwasher final rinse (82 °C or above)", "unit": "c", "min_v": 820, "critical": true},
    {"kind": "number", "label": "ความเข้มข้นคลอรีนในน้ำแช่ฆ่าเชื้อ (50–100 ppm)", "label_en": "Chlorine in the sanitising soak (50–100 ppm)", "unit": "ppm", "min_v": 500, "max_v": 1000},
    {"kind": "yesno", "label": "ภาชนะที่ล้างแล้วคว่ำบนชั้นสูงจากพื้นอย่างน้อย 60 ซม.", "label_en": "Clean dishes stored upside down at least 60 cm above the floor"}]},
  {"preset": "hygiene", "name": "สุขอนามัยพนักงาน", "name_en": "Staff hygiene", "schedule": "opening", "due_time": "10:00", "grace_min": 30, "role": "manager", "items": [
    {"kind": "yesno", "label": "ไม่มีพนักงานที่มีไข้ ท้องเสีย อาเจียน หรือไอ ทำงานกับอาหาร", "label_en": "Nobody with fever, diarrhoea, vomiting or a cough handles food", "critical": true},
    {"kind": "yesno", "label": "ไม่มีแผลที่มือ หรือปิดแผลด้วยวัสดุกันน้ำแล้ว", "label_en": "No cuts on hands, or covered with a waterproof dressing"},
    {"kind": "yesno", "label": "เล็บสั้น ไม่ทาเล็บ ไม่สวมเครื่องประดับ", "label_en": "Short nails, no nail polish, no jewellery"},
    {"kind": "yesno", "label": "สวมผ้ากันเปื้อนและหมวก/เน็ตคลุมผม", "label_en": "Apron on and hair covered"},
    {"kind": "yesno", "label": "ล้างมือก่อนเริ่มงาน", "label_en": "Hands washed before starting"}]}
]$j$::jsonb
$$;
revoke all on function public.food_safety_presets() from public, anon;
grant execute on function public.food_safety_presets() to authenticated, service_role;

-- p = { store_id, preset } → the new checklist's id (one tap; refused when that ready-made checklist is already in the shop)
create or replace function public.add_food_safety_preset(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v jsonb; v_store uuid := (p ->> 'store_id')::uuid;
begin
  select x into v from jsonb_array_elements(public.food_safety_presets()) x where x ->> 'preset' = p ->> 'preset';
  if v is null then raise exception 'unknown ready-made checklist' using errcode = '22023'; end if;
  if not public.fs_can_manage(v_store) then raise exception 'checklists are set up by the owner or a manager' using errcode = '42501'; end if;
  if exists (select 1 from public.food_safety_templates t where t.store_id = v_store and t.preset = p ->> 'preset') then
    raise exception 'this ready-made checklist is already in the shop' using errcode = '23505';
  end if;
  return public.save_food_safety_template(v || jsonb_build_object('store_id', v_store));
end $$;

-- the managers hear about a failed critical item at once (app + LINE, urgent, once per run)
create or replace function public.food_safety_fail_notice(p_run uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.food_safety_runs%rowtype; v_th text; v_en text;
begin
  select * into r from public.food_safety_runs where id = p_run;
  select string_agg(a.label, ', ' order by a.pos), string_agg(coalesce(a.label_en, a.label), ', ' order by a.pos) into v_th, v_en
    from public.food_safety_answers a where a.run_id = p_run and a.critical and not a.passed;
  perform public.notify_managers(r.org_id, r.store_id, jsonb_build_object('kind', 'food_safety.fail', 'href', '/food-safety', 'urgent', true,
    'dedupe', 'fs-fail:' || r.id,
    'title', jsonb_build_object('th', left('ไม่ผ่านข้อสำคัญ: ' || r.template_name, 100), 'en', left('Critical item failed: ' || r.template_name, 100)),
    'body', jsonb_build_object('th', left(v_th || ' — ดูการแก้ไขในบันทึก', 900), 'en', left(v_en || ' — see the corrective action in the record', 900))));
exception when others then
  raise warning 'food_safety_fail_notice failed: %', sqlerrm;
end $$;
revoke all on function public.food_safety_fail_notice(uuid) from public, anon, authenticated;

-- p = { client_id, template_id, slot_at?, note?, answers: [{ item_id, yes?, value_v?, text?, action?, action_note?, photo? }] }
--   → { id, slot_at, on_time, failed, critical_failed, replay }
create or replace function public.submit_food_safety_run(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t public.food_safety_templates%rowtype; r public.food_safety_runs%rowtype; it public.food_safety_items%rowtype;
        v_id uuid := (p ->> 'client_id')::uuid; v_slot timestamptz := nullif(p ->> 'slot_at', '')::timestamptz;
        a jsonb; v_yes boolean; v_val integer; v_text text; v_pass boolean; v_action text; v_anote text; v_photo bytea; v_ans uuid;
        v_failed integer := 0; v_crit integer := 0; v_staff uuid; v_given integer;
begin
  if v_id is null then raise exception 'a client id is needed' using errcode = '22023'; end if;
  select * into t from public.food_safety_templates where id = (p ->> 'template_id')::uuid;
  if not found or not public.fs_can_log(t.store_id) then raise exception 'checklists need a shop role' using errcode = '42501'; end if;
  select * into r from public.food_safety_runs where id = v_id;
  if found then
    if r.template_id <> t.id then raise exception 'this id belongs to another check' using errcode = '23505'; end if;
    return jsonb_build_object('id', r.id, 'slot_at', r.slot_at, 'on_time', r.on_time, 'failed', r.failed, 'critical_failed', r.critical_failed, 'replay', true);
  end if;
  if not public.food_safety_enabled(t.store_id) then raise exception 'food-safety checklists are off in this shop' using errcode = '0A000'; end if;
  if not t.active then raise exception 'this checklist is switched off' using errcode = '22023'; end if;
  if not public.fs_role_ok(t.store_id, t.role) then raise exception 'this checklist is for another role' using errcode = '42501'; end if;
  if v_slot is not null then
    -- only a real due time of this checklist, from yesterday morning up to four hours ahead
    if v_slot > now() + interval '4 hours' or v_slot < now() - interval '36 hours'
       or not exists (select 1 from generate_series((now() at time zone 'Asia/Bangkok')::date - 1, (now() at time zone 'Asia/Bangkok')::date, interval '1 day') d,
                             public.fs_slots(t, d::date) x where x = v_slot) then
      raise exception 'not a due time of this checklist' using errcode = '22023';
    end if;
    if exists (select 1 from public.food_safety_runs x where x.template_id = t.id and x.slot_at = v_slot) then
      raise exception 'this check was already done' using errcode = '23505';
    end if;
  end if;
  if jsonb_typeof(p -> 'answers') <> 'array' then raise exception 'answers are needed' using errcode = '22023'; end if;
  select count(*) into v_given from jsonb_array_elements(p -> 'answers');
  if v_given <> (select count(*) from public.food_safety_items i where i.template_id = t.id and i.active)
     or v_given <> (select count(distinct x ->> 'item_id') from jsonb_array_elements(p -> 'answers') x) then
    raise exception 'every item of the checklist needs one answer' using errcode = '23514';
  end if;
  select f.id into v_staff from public.staff f where f.org_id = t.org_id and f.user_id = auth.uid() and f.active limit 1;
  -- the answers go in first (their link to the run is checked at commit), then the run with its counts: nothing is ever updated
  for a in select * from jsonb_array_elements(p -> 'answers') loop
    select * into it from public.food_safety_items i where i.id = nullif(a ->> 'item_id', '')::uuid and i.template_id = t.id and i.active;
    if not found then raise exception 'unknown checklist item' using errcode = '22023'; end if;
    v_yes := null; v_val := null; v_text := null;
    begin
      v_photo := public.ops_photo_bytes(a -> 'photo');
      if it.kind = 'yesno' then
        v_yes := (a ->> 'yes')::boolean;
        if v_yes is null then raise exception 'answer yes or no' using errcode = '23514'; end if;
        v_pass := v_yes;
      elsif it.kind = 'number' then
        v_val := (a ->> 'value_v')::integer;
        if v_val is null or v_val not between -100000 and 1000000 then raise exception 'a number is needed' using errcode = '23514'; end if;
        v_pass := (it.min_v is null or v_val >= it.min_v) and (it.max_v is null or v_val <= it.max_v);
      elsif it.kind = 'text' then
        v_text := left(nullif(btrim(coalesce(a ->> 'text', '')), ''), 300);
        if v_text is null then raise exception 'a text is needed' using errcode = '23514'; end if;
        v_pass := true;
      else
        if v_photo is null then raise exception 'a photo is needed' using errcode = '23514'; end if;
        v_pass := true;
      end if;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'an answer is not valid' using errcode = '23514';
    end;
    v_action := null; v_anote := null;
    if not v_pass then
      v_action := a ->> 'action';
      v_anote := left(nullif(btrim(coalesce(a ->> 'action_note', '')), ''), 300);
      if v_action is null or v_action not in ('redo', 'discard', 'moved', 'cleaned', 'repair', 'told_manager', 'other') or length(coalesce(v_anote, '')) < 3 then
        raise exception 'a failed item needs the corrective action and a note' using errcode = '23514';
      end if;
      v_failed := v_failed + 1;
      if it.critical then v_crit := v_crit + 1; end if;
    end if;
    insert into public.food_safety_answers (org_id, store_id, run_id, item_id, pos, kind, label, label_en, unit, min_v, max_v, critical,
                                            yes, value_v, text_v, passed, action, action_note, has_photo)
    values (t.org_id, t.store_id, v_id, it.id, it.pos, it.kind, it.label, it.label_en, it.unit, it.min_v, it.max_v, it.critical,
            v_yes, v_val, v_text, v_pass, v_action, v_anote, v_photo is not null)
    returning id into v_ans;
    if v_photo is not null then
      insert into public.food_safety_photos (answer_id, store_id, mime, data) values (v_ans, t.store_id, a -> 'photo' ->> 'mime', v_photo);
    end if;
  end loop;
  insert into public.food_safety_runs (id, org_id, store_id, template_id, template_name, slot_at, on_time, failed, critical_failed, note, staff_id, created_by)
  values (v_id, t.org_id, t.store_id, t.id, t.name, v_slot, case when v_slot is not null then now() <= v_slot + make_interval(mins => t.grace_min) end,
          v_failed, v_crit, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 300), v_staff, auth.uid())
  returning * into r;
  if v_crit > 0 then perform public.food_safety_fail_notice(v_id); end if;
  return jsonb_build_object('id', r.id, 'slot_at', r.slot_at, 'on_time', r.on_time, 'failed', r.failed, 'critical_failed', r.critical_failed, 'replay', false);
end $$;

-- the photo of one answer, for people who work in that shop → { mime, data (base64) } or null
create or replace function public.food_safety_photo(p_answer uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ph public.food_safety_photos%rowtype;
begin
  select * into ph from public.food_safety_photos where answer_id = p_answer and expires_at > now();
  if not found then return null; end if;
  if not (public.fs_can_log(ph.store_id) or public.fs_can_manage(ph.store_id)) then raise exception 'the record needs a shop role' using errcode = '42501'; end if;
  return jsonb_build_object('mime', ph.mime, 'data', encode(ph.data, 'base64'));
end $$;

-- p = { store_id, from, to (Bangkok dates, ≤ 62 days) }
--   → { templates: [... with items], slots: [{ template_id, slot_at, due_by, status, run_id }], runs: [... with answers],
--       summary: { due, on_time, late, missed, open, on_time_bps, failed, critical_failed } }
-- status: done (in time) · late (done after due + grace) · missed (not done, past due + grace) · due (now in its window) · upcoming
create or replace function public.food_safety_log(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date; v_slots jsonb; v_runs jsonb;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.fs_can_log(s.id) or public.fs_can_manage(s.id)) then raise exception 'the record needs a shop role' using errcode = '42501'; end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 61 then raise exception 'a period of up to 62 days' using errcode = '22023'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('template_id', x.tid, 'slot_at', x.slot, 'due_by', x.due_by, 'run_id', x.run_id,
           'status', case when x.run_id is not null then case when x.on_time then 'done' else 'late' end
                          when now() > x.due_by then 'missed' when x.slot <= now() + interval '4 hours' then 'due' else 'upcoming' end)
           order by x.slot, x.tid), '[]'::jsonb)
    into v_slots
    from (select t.id as tid, sl as slot, sl + make_interval(mins => t.grace_min) as due_by, r.id as run_id, r.on_time
            from public.food_safety_templates t
            cross join generate_series(v_from, v_to, interval '1 day') d
            cross join lateral public.fs_slots(t, d::date) sl
            left join public.food_safety_runs r on r.template_id = t.id and r.slot_at = sl
           where t.store_id = s.id and t.active and sl >= date_trunc('day', t.created_at at time zone 'Asia/Bangkok') at time zone 'Asia/Bangkok') x;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'template_id', r.template_id, 'name', r.template_name, 'slot_at', r.slot_at,
           'at', r.created_at, 'on_time', r.on_time, 'failed', r.failed, 'critical_failed', r.critical_failed, 'note', r.note,
           'by', st.display_name,
           'answers', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'item_id', a.item_id, 'kind', a.kind, 'label', a.label,
                         'label_en', a.label_en, 'unit', a.unit, 'min_v', a.min_v, 'max_v', a.max_v, 'critical', a.critical, 'yes', a.yes,
                         'value_v', a.value_v, 'text', a.text_v, 'passed', a.passed, 'action', a.action, 'action_note', a.action_note,
                         'has_photo', a.has_photo and exists (select 1 from public.food_safety_photos ph where ph.answer_id = a.id and ph.expires_at > now())) order by a.pos), '[]'::jsonb)
                         from public.food_safety_answers a where a.run_id = r.id)) order by r.created_at desc), '[]'::jsonb)
    into v_runs
    from public.food_safety_runs r left join public.staff st on st.id = r.staff_id
   where r.store_id = s.id and (r.created_at at time zone 'Asia/Bangkok')::date between v_from and v_to;
  return jsonb_build_object(
    'templates', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'name_en', t.name_en, 'schedule', t.schedule,
        'due_time', to_char(t.due_time, 'HH24:MI'), 'weekday', t.weekday, 'every_hours', t.every_hours,
        'from_time', to_char(t.from_time, 'HH24:MI'), 'to_time', to_char(t.to_time, 'HH24:MI'), 'grace_min', t.grace_min, 'role', t.role,
        'preset', t.preset, 'active', t.active, 'can_fill', public.fs_role_ok(s.id, t.role),
        'items', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind, 'label', i.label, 'label_en', i.label_en, 'unit', i.unit,
                    'min_v', i.min_v, 'max_v', i.max_v, 'critical', i.critical) order by i.pos), '[]'::jsonb)
                    from public.food_safety_items i where i.template_id = t.id and i.active)) order by t.active desc, t.name)
      from public.food_safety_templates t where t.store_id = s.id), '[]'::jsonb),
    'slots', v_slots,
    'runs', v_runs,
    'can_manage', public.fs_can_manage(s.id),
    'summary', jsonb_build_object(
      'due', (select count(*) from jsonb_array_elements(v_slots) x where x ->> 'status' in ('done', 'late', 'missed')),
      'on_time', (select count(*) from jsonb_array_elements(v_slots) x where x ->> 'status' = 'done'),
      'late', (select count(*) from jsonb_array_elements(v_slots) x where x ->> 'status' = 'late'),
      'missed', (select count(*) from jsonb_array_elements(v_slots) x where x ->> 'status' = 'missed'),
      'open', (select count(*) from jsonb_array_elements(v_slots) x where x ->> 'status' = 'due'),
      'on_time_bps', (select case when count(*) filter (where x ->> 'status' in ('done', 'late', 'missed')) = 0 then null
                                  else round(count(*) filter (where x ->> 'status' = 'done') * 10000.0
                                             / count(*) filter (where x ->> 'status' in ('done', 'late', 'missed')))::integer end
                        from jsonb_array_elements(v_slots) x),
      'failed', (select coalesce(sum((x ->> 'failed')::integer), 0) from jsonb_array_elements(v_runs) x),
      'critical_failed', (select coalesce(sum((x ->> 'critical_failed')::integer), 0) from jsonb_array_elements(v_runs) x)));
end $$;

-- the tick: a due time nobody filled by due + grace tells the managers once (only the last 24 hours, never before the checklist existed)
create or replace function public.food_safety_overdue_check() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0; v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  for r in select t.*, sl
             from public.food_safety_templates t
             cross join generate_series(v_today - 1, v_today, interval '1 day') d
             cross join lateral public.fs_slots(t, d::date) sl
            where t.active and public.food_safety_enabled(t.store_id)
              and sl + make_interval(mins => t.grace_min) < now() and sl > now() - interval '24 hours' and sl >= t.created_at
              and not exists (select 1 from public.food_safety_runs x where x.template_id = t.id and x.slot_at = sl)
              and not exists (select 1 from public.food_safety_late l where l.template_id = t.id and l.slot_at = sl) loop
    insert into public.food_safety_late (template_id, slot_at) values (r.id, r.sl) on conflict do nothing;
    continue when not found;
    perform public.notify_managers(r.org_id, r.store_id, jsonb_build_object('kind', 'food_safety.late', 'href', '/food-safety',
      'dedupe', 'fs-late:' || r.id || ':' || extract(epoch from r.sl)::bigint,
      'title', jsonb_build_object('th', left('ยังไม่ได้ทำ: ' || r.name, 100), 'en', left('Not done yet: ' || coalesce(r.name_en, r.name), 100)),
      'body', jsonb_build_object('th', 'กำหนดเวลา ' || to_char(r.sl at time zone 'Asia/Bangkok', 'DD/MM HH24:MI') || ' ยังไม่มีใครบันทึก',
                                 'en', 'Due ' || to_char(r.sl at time zone 'Asia/Bangkok', 'DD/MM HH24:MI') || ' — nobody has filled it in')));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.food_safety_overdue_check() from public, anon, authenticated;
grant execute on function public.food_safety_overdue_check() to service_role;

revoke all on function public.save_food_safety_template(jsonb), public.add_food_safety_preset(jsonb), public.submit_food_safety_run(jsonb),
  public.food_safety_photo(uuid), public.food_safety_log(jsonb) from public, anon;
grant execute on function public.save_food_safety_template(jsonb), public.add_food_safety_preset(jsonb), public.submit_food_safety_run(jsonb),
  public.food_safety_photo(uuid), public.food_safety_log(jsonb) to authenticated, service_role;

-- ══ 2 · EQUIPMENT MAINTENANCE LOG ════════════════════════════════════════════════════════════════════
create table public.equipment (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references public.orgs (id) on delete cascade,
  store_id       uuid not null references public.stores (id) on delete cascade,
  name           text not null check (length(btrim(name)) between 1 and 80),
  kind           text not null default 'other' check (kind in ('fridge', 'freezer', 'oven', 'stove', 'fryer', 'grill', 'dishwasher', 'coffee',
                                                                'ice', 'aircon', 'hood', 'water', 'pos', 'vehicle', 'other')),
  zone           text not null default '' check (length(zone) <= 40),
  brand          text check (brand is null or length(brand) <= 60),
  model          text check (model is null or length(model) <= 60),
  serial         text check (serial is null or length(serial) <= 60),
  bought_on      date,
  warranty_until date,
  vendor         text check (vendor is null or length(vendor) <= 200),
  fridge_id      uuid references public.fridges (id) on delete set null,
  note           text check (note is null or length(note) <= 300),
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (store_id, name),
  check (warranty_until is null or bought_on is null or warranty_until >= bought_on)
);
create table public.equipment_plans (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  equipment_id  uuid not null references public.equipment (id) on delete cascade,
  task          text not null check (length(btrim(task)) between 1 and 120),
  every_days    integer check (every_days between 1 and 3650),
  every_months  integer check (every_months between 1 and 120),
  first_due     date not null,
  last_done     date,
  next_due      date not null,                    -- kept by a trigger: first_due, or last_done + the interval
  last_notified date,                             -- the due date the managers were last told about
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  check ((every_days is null) <> (every_months is null))
);
create index equipment_plans_equipment_idx on public.equipment_plans (equipment_id);
create table public.equipment_breakdowns (
  id           uuid primary key,                  -- the client's id: a replay returns the first answer
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  equipment_id uuid not null references public.equipment (id) on delete cascade,
  problem      text not null check (length(btrim(problem)) between 3 and 300),
  urgent       boolean not null default false,
  status       text not null default 'open' check (status in ('open', 'in_repair', 'fixed')),
  reported_by  uuid references public.staff (id) on delete set null,
  reported_at  timestamptz not null default now(),
  in_repair_at timestamptz,
  fixed_at     timestamptz,
  service_id   uuid,
  status_note  text check (status_note is null or length(status_note) <= 200),
  updated_by   uuid references public.staff (id) on delete set null
);
create index equipment_breakdowns_store_idx on public.equipment_breakdowns (store_id, status);
create table public.equipment_services (
  id           uuid primary key,                  -- the client's id
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  equipment_id uuid not null references public.equipment (id) on delete cascade,
  plan_id      uuid references public.equipment_plans (id),
  breakdown_id uuid references public.equipment_breakdowns (id),
  done_on      date not null,
  kind         text not null check (kind in ('planned', 'repair', 'inspection')),
  done_by      uuid references public.staff (id) on delete set null,
  technician   text check (technician is null or length(technician) <= 120),
  cost         bigint not null default 0 check (cost between 0 and 100000000000),   -- satang
  parts        text check (parts is null or length(parts) <= 200),
  note         text check (note is null or length(note) <= 500),
  has_photo    boolean not null default false,
  expense_id   uuid references public.shop_expenses (id) on delete set null,       -- posted to the daily P&L (once)
  created_by   uuid,
  created_at   timestamptz not null default now()
);
create index equipment_services_store_idx on public.equipment_services (store_id, done_on);
create table public.equipment_service_photos (
  service_id uuid primary key references public.equipment_services (id) on delete cascade,
  store_id   uuid not null references public.stores (id) on delete cascade,
  mime       text not null,
  data       bytea not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '13 months'
);
alter table public.equipment enable row level security;
alter table public.equipment_plans enable row level security;
alter table public.equipment_breakdowns enable row level security;
alter table public.equipment_services enable row level security;
alter table public.equipment_service_photos enable row level security;
create policy equipment_read on public.equipment for select to authenticated using (public.can_access_store(org_id, store_id));
create policy equipment_plans_read on public.equipment_plans for select to authenticated using (public.can_access_store(org_id, store_id));
create policy equipment_breakdowns_read on public.equipment_breakdowns for select to authenticated using (public.can_access_store(org_id, store_id));
revoke all on public.equipment, public.equipment_plans, public.equipment_breakdowns, public.equipment_services, public.equipment_service_photos
  from anon, authenticated;
grant select on public.equipment, public.equipment_plans, public.equipment_breakdowns to authenticated;
-- service records carry money: read through equipment_view only
create trigger equipment_live after insert or update on public.equipment for each row execute function public.live_ping_row('store:{store_id}');
create trigger equipment_breakdowns_live after insert or update on public.equipment_breakdowns for each row execute function public.live_ping_row('store:{store_id}');

-- next due = the first due date until the task was done once, then the last time it was done + the interval
create or replace function public.equipment_plan_due() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.next_due := case when new.last_done is null then new.first_due
                       when new.every_days is not null then new.last_done + new.every_days
                       else (new.last_done + make_interval(months => new.every_months))::date end;
  return new;
end $$;
create trigger equipment_plan_due_trg before insert or update on public.equipment_plans for each row execute function public.equipment_plan_due();

-- service records are history: only the posting to the P&L may be set (or cleared when that expense is deleted)
create or replace function public.equipment_services_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.done_by is null and (to_jsonb(new) - 'done_by') = (to_jsonb(old) - 'done_by') then
    return new;   -- a deleted staff member's reference becomes empty
  end if;
  if tg_op = 'DELETE' or (to_jsonb(new) - 'expense_id') <> (to_jsonb(old) - 'expense_id')
     or (old.expense_id is not null and new.expense_id is not null and new.expense_id <> old.expense_id) then
    raise exception 'service records are history' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger equipment_services_guard_trg before update or delete on public.equipment_services for each row execute function public.equipment_services_guard();
-- a breakdown report is history too: only its status moves forward (open → in repair → fixed)
create or replace function public.equipment_breakdowns_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'breakdown reports are history' using errcode = '23514'; end if;
  -- a deleted staff member's references become empty
  if (to_jsonb(new) - 'reported_by' - 'updated_by') = (to_jsonb(old) - 'reported_by' - 'updated_by')
     and (new.reported_by is null or new.reported_by = old.reported_by) and (new.updated_by is null or new.updated_by = old.updated_by) then
    return new;
  end if;
  if (to_jsonb(new) - 'status' - 'in_repair_at' - 'fixed_at' - 'service_id' - 'status_note' - 'updated_by')
     <> (to_jsonb(old) - 'status' - 'in_repair_at' - 'fixed_at' - 'service_id' - 'status_note' - 'updated_by')
     or old.status = 'fixed' or (old.status = 'in_repair' and new.status = 'open') then
    raise exception 'breakdown reports are history' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger equipment_breakdowns_guard_trg before update or delete on public.equipment_breakdowns for each row execute function public.equipment_breakdowns_guard();

-- who reports a breakdown: anyone who works the floor or the kitchen (and the managers)
create or replace function public.eq_can_report(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null and public.can_access_store(s.org_id, s.id)
                    and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'order.create') or public.has_permission(s.org_id, 'kds.use')
                         or public.has_permission(s.org_id, 'stock.manage') or public.has_permission(s.org_id, 'staff.manage')))
$$;
-- who keeps the register, the plans and the service records: the owner, stock managers and team managers
create or replace function public.eq_can_manage(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null and public.can_access_store(s.org_id, s.id)
                    and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'stock.manage') or public.has_permission(s.org_id, 'staff.manage')))
$$;
revoke all on function public.eq_can_report(uuid), public.eq_can_manage(uuid) from public, anon;
grant execute on function public.eq_can_report(uuid), public.eq_can_manage(uuid) to authenticated, service_role;

-- p = { store_id, id?, name, kind?, zone?, brand?, model?, serial?, bought_on?, warranty_until?, vendor?, fridge_id?, note?, active? }
create or replace function public.save_equipment(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_id uuid := nullif(p ->> 'id', '')::uuid; v_fridge uuid := nullif(p ->> 'fridge_id', '')::uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.eq_can_manage(s.id) then raise exception 'equipment is kept by the owner or a manager' using errcode = '42501'; end if;
  if not public.equipment_enabled(s.id) then raise exception 'the maintenance log is off in this shop' using errcode = '0A000'; end if;
  if v_fridge is not null and not exists (select 1 from public.fridges f where f.id = v_fridge and f.store_id = s.id) then
    raise exception 'that fridge is not in this shop' using errcode = '22023';
  end if;
  begin
    if v_id is null then
      insert into public.equipment (org_id, store_id, name, kind, zone, brand, model, serial, bought_on, warranty_until, vendor, fridge_id, note, active)
      values (s.org_id, s.id, btrim(p ->> 'name'), coalesce(nullif(p ->> 'kind', ''), 'other'), btrim(coalesce(p ->> 'zone', '')),
              nullif(btrim(coalesce(p ->> 'brand', '')), ''), nullif(btrim(coalesce(p ->> 'model', '')), ''), nullif(btrim(coalesce(p ->> 'serial', '')), ''),
              nullif(p ->> 'bought_on', '')::date, nullif(p ->> 'warranty_until', '')::date, nullif(btrim(coalesce(p ->> 'vendor', '')), ''), v_fridge,
              nullif(btrim(coalesce(p ->> 'note', '')), ''), coalesce((p ->> 'active')::boolean, true))
      returning id into v_id;
    else
      update public.equipment set name = btrim(p ->> 'name'), kind = coalesce(nullif(p ->> 'kind', ''), kind), zone = btrim(coalesce(p ->> 'zone', '')),
             brand = nullif(btrim(coalesce(p ->> 'brand', '')), ''), model = nullif(btrim(coalesce(p ->> 'model', '')), ''),
             serial = nullif(btrim(coalesce(p ->> 'serial', '')), ''), bought_on = nullif(p ->> 'bought_on', '')::date,
             warranty_until = nullif(p ->> 'warranty_until', '')::date, vendor = nullif(btrim(coalesce(p ->> 'vendor', '')), ''),
             fridge_id = v_fridge, note = nullif(btrim(coalesce(p ->> 'note', '')), ''), active = coalesce((p ->> 'active')::boolean, active),
             updated_at = now()
       where id = v_id and store_id = s.id;
      if not found then raise exception 'unknown equipment' using errcode = '22023'; end if;
    end if;
  exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
    raise exception 'the equipment details are not valid' using errcode = '22023';
  end;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'equipment', v_id::text, jsonb_build_object('name', p ->> 'name', 'active', p -> 'active'), 'db');
  return v_id;
end $$;

-- p = { equipment_id, id?, task, every_days? | every_months?, first_due, active? }
create or replace function public.save_equipment_plan(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare e public.equipment%rowtype; v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  select * into e from public.equipment where id = (p ->> 'equipment_id')::uuid;
  if not found or not public.eq_can_manage(e.store_id) then raise exception 'equipment is kept by the owner or a manager' using errcode = '42501'; end if;
  if not public.equipment_enabled(e.store_id) then raise exception 'the maintenance log is off in this shop' using errcode = '0A000'; end if;
  begin
    if v_id is null then
      insert into public.equipment_plans (org_id, store_id, equipment_id, task, every_days, every_months, first_due, next_due, active)
      values (e.org_id, e.store_id, e.id, btrim(p ->> 'task'), (p ->> 'every_days')::integer, (p ->> 'every_months')::integer,
              coalesce((p ->> 'first_due')::date, (now() at time zone 'Asia/Bangkok')::date), (now() at time zone 'Asia/Bangkok')::date,
              coalesce((p ->> 'active')::boolean, true))
      returning id into v_id;
    else
      update public.equipment_plans set task = btrim(p ->> 'task'), every_days = (p ->> 'every_days')::integer, every_months = (p ->> 'every_months')::integer,
             first_due = coalesce((p ->> 'first_due')::date, first_due), active = coalesce((p ->> 'active')::boolean, active)
       where id = v_id and equipment_id = e.id;
      if not found then raise exception 'unknown plan' using errcode = '22023'; end if;
    end if;
  exception when invalid_text_representation or numeric_value_out_of_range or invalid_datetime_format or datetime_field_overflow then
    raise exception 'the plan is not valid' using errcode = '22023';
  end;
  perform public.audit_record(e.org_id, e.store_id, 'settings.change', 'equipment_plans', v_id::text,
    jsonb_build_object('every_days', p -> 'every_days', 'every_months', p -> 'every_months', 'active', p -> 'active'), 'db');
  return v_id;
end $$;

-- p = { client_id, equipment_id, problem, urgent? } → { id, replay } — the managers are told (urgent when the reporter says so)
create or replace function public.report_breakdown(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.equipment%rowtype; b public.equipment_breakdowns%rowtype; v_id uuid := (p ->> 'client_id')::uuid; v_staff uuid;
        v_urgent boolean := coalesce((p ->> 'urgent')::boolean, false); v_problem text := btrim(coalesce(p ->> 'problem', ''));
begin
  if v_id is null then raise exception 'a client id is needed' using errcode = '22023'; end if;
  select * into e from public.equipment where id = (p ->> 'equipment_id')::uuid;
  if not found or not public.eq_can_report(e.store_id) then raise exception 'reporting a breakdown needs a shop role' using errcode = '42501'; end if;
  select * into b from public.equipment_breakdowns where id = v_id;
  if found then return jsonb_build_object('id', b.id, 'replay', true); end if;
  if not public.equipment_enabled(e.store_id) then raise exception 'the maintenance log is off in this shop' using errcode = '0A000'; end if;
  if not e.active then raise exception 'this equipment is not in use' using errcode = '22023'; end if;
  if length(v_problem) not between 3 and 300 then raise exception 'write what is wrong' using errcode = '23514'; end if;
  select f.id into v_staff from public.staff f where f.org_id = e.org_id and f.user_id = auth.uid() and f.active limit 1;
  insert into public.equipment_breakdowns (id, org_id, store_id, equipment_id, problem, urgent, reported_by)
  values (v_id, e.org_id, e.store_id, e.id, v_problem, v_urgent, v_staff);
  perform public.notify_managers(e.org_id, e.store_id, jsonb_build_object('kind', 'equipment.breakdown', 'href', '/equipment', 'urgent', v_urgent,
    'dedupe', 'eq-bd:' || v_id,
    'title', jsonb_build_object('th', left(case when v_urgent then 'ด่วน: ' else '' end || e.name || ' เสีย', 100),
                                'en', left(case when v_urgent then 'Urgent: ' else '' end || e.name || ' is broken', 100)),
    'body', jsonb_build_object('th', left(v_problem, 900), 'en', left(v_problem, 900))));
  return jsonb_build_object('id', v_id, 'replay', false);
end $$;

-- p = { id, status ('in_repair' | 'fixed'), note? } — forward only
create or replace function public.set_breakdown_status(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare b public.equipment_breakdowns%rowtype; v_status text := p ->> 'status'; v_staff uuid;
begin
  select * into b from public.equipment_breakdowns where id = (p ->> 'id')::uuid for update;
  if not found or not public.eq_can_manage(b.store_id) then raise exception 'equipment is kept by the owner or a manager' using errcode = '42501'; end if;
  if v_status is null or v_status not in ('in_repair', 'fixed') or b.status = 'fixed' or b.status = v_status then
    raise exception 'a breakdown moves forward only' using errcode = '23514';
  end if;
  select f.id into v_staff from public.staff f where f.org_id = b.org_id and f.user_id = auth.uid() and f.active limit 1;
  update public.equipment_breakdowns set status = v_status, updated_by = v_staff,
         in_repair_at = case when v_status = 'in_repair' then now() else in_repair_at end,
         fixed_at = case when v_status = 'fixed' then now() else fixed_at end,
         status_note = coalesce(left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), status_note)
   where id = b.id;
end $$;

-- p = { client_id, equipment_id, plan_id?, breakdown_id?, done_on, kind, done_by? (staff id), technician?, cost?, parts?, note?, photo? }
--   → { id, replay }. A planned task moves its plan's next due date; a repair can close the breakdown it fixed.
create or replace function public.record_equipment_service(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare e public.equipment%rowtype; sv public.equipment_services%rowtype; v_id uuid := (p ->> 'client_id')::uuid; v_plan uuid := nullif(p ->> 'plan_id', '')::uuid;
        v_bd uuid := nullif(p ->> 'breakdown_id', '')::uuid; v_by uuid := nullif(p ->> 'done_by', '')::uuid; v_day date; v_cost bigint; v_photo bytea;
        v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  if v_id is null then raise exception 'a client id is needed' using errcode = '22023'; end if;
  select * into e from public.equipment where id = (p ->> 'equipment_id')::uuid;
  if not found or not public.eq_can_manage(e.store_id) then raise exception 'service records are kept by the owner or a manager' using errcode = '42501'; end if;
  select * into sv from public.equipment_services where id = v_id;
  if found then return jsonb_build_object('id', sv.id, 'replay', true); end if;
  if not public.equipment_enabled(e.store_id) then raise exception 'the maintenance log is off in this shop' using errcode = '0A000'; end if;
  begin
    v_day := coalesce((p ->> 'done_on')::date, v_today);
    v_cost := coalesce((p ->> 'cost')::bigint, 0);
  exception when others then raise exception 'the service record is not valid' using errcode = '22023';
  end;
  if v_day > v_today or v_day < v_today - 366 then raise exception 'the date must be within the last year' using errcode = '22023'; end if;
  if v_cost not between 0 and 100000000000 then raise exception 'the cost is not valid' using errcode = '22023'; end if;
  if coalesce(p ->> 'kind', '') not in ('planned', 'repair', 'inspection') then raise exception 'unknown kind of service' using errcode = '22023'; end if;
  if v_plan is not null and not exists (select 1 from public.equipment_plans x where x.id = v_plan and x.equipment_id = e.id) then
    raise exception 'that plan belongs to other equipment' using errcode = '22023';
  end if;
  if v_bd is not null and not exists (select 1 from public.equipment_breakdowns x where x.id = v_bd and x.equipment_id = e.id) then
    raise exception 'that breakdown belongs to other equipment' using errcode = '22023';
  end if;
  if v_by is not null and not exists (select 1 from public.staff f where f.id = v_by and f.org_id = e.org_id) then
    raise exception 'unknown staff member' using errcode = '22023';
  end if;
  v_photo := public.ops_photo_bytes(p -> 'photo');
  insert into public.equipment_services (id, org_id, store_id, equipment_id, plan_id, breakdown_id, done_on, kind, done_by, technician, cost, parts, note,
                                         has_photo, created_by)
  values (v_id, e.org_id, e.store_id, e.id, v_plan, v_bd, v_day, p ->> 'kind', v_by, left(nullif(btrim(coalesce(p ->> 'technician', '')), ''), 120), v_cost,
          left(nullif(btrim(coalesce(p ->> 'parts', '')), ''), 200), left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 500), v_photo is not null, auth.uid());
  if v_photo is not null then
    insert into public.equipment_service_photos (service_id, store_id, mime, data) values (v_id, e.store_id, p -> 'photo' ->> 'mime', v_photo);
  end if;
  if v_plan is not null then
    update public.equipment_plans set last_done = greatest(coalesce(last_done, v_day), v_day) where id = v_plan;
  end if;
  if v_bd is not null then
    update public.equipment_breakdowns set status = 'fixed', fixed_at = now(), service_id = v_id,
           updated_by = (select f.id from public.staff f where f.org_id = e.org_id and f.user_id = auth.uid() and f.active limit 1)
     where id = v_bd and status <> 'fixed';
  end if;
  return jsonb_build_object('id', v_id, 'replay', false);
end $$;

-- the photo of a service record's bill → { mime, data (base64) } or null
create or replace function public.equipment_service_photo(p_service uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ph public.equipment_service_photos%rowtype;
begin
  select * into ph from public.equipment_service_photos where service_id = p_service and expires_at > now();
  if not found then return null; end if;
  if not (public.eq_can_manage(ph.store_id) or public.can_view_finance(ph.store_id)) then raise exception 'service records are for managers' using errcode = '42501'; end if;
  return jsonb_build_object('mime', ph.mime, 'data', encode(ph.data, 'base64'));
end $$;

-- p = { store_id, month ('YYYY-MM') } → the register, plans with their next due date, breakdowns (open + fixed in the last 30 days)
--   and, for managers, the month's service records and cost (posted to the P&L / not yet)
create or replace function public.equipment_view(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_month date; v_today date := (now() at time zone 'Asia/Bangkok')::date; v_mgr boolean; v_fin boolean;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.eq_can_report(s.id) or public.eq_can_manage(s.id)) then raise exception 'the maintenance log needs a shop role' using errcode = '42501'; end if;
  begin
    v_month := coalesce(to_date(p ->> 'month', 'YYYY-MM'), date_trunc('month', v_today)::date);
  exception when others then raise exception 'a month like 2026-12' using errcode = '22023';
  end;
  v_mgr := public.eq_can_manage(s.id) or public.can_view_finance(s.id);
  v_fin := public.can_manage_finance(s.id);
  return jsonb_build_object(
    'can_manage', public.eq_can_manage(s.id), 'can_post', v_fin, 'today', v_today, 'month', to_char(v_month, 'YYYY-MM'),
    'equipment', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'kind', e.kind, 'zone', e.zone, 'brand', e.brand,
        'model', e.model, 'serial', e.serial, 'bought_on', e.bought_on, 'warranty_until', e.warranty_until, 'vendor', e.vendor,
        'fridge_id', e.fridge_id, 'fridge', (select f.name from public.fridges f where f.id = e.fridge_id), 'note', e.note, 'active', e.active,
        'plans', (select coalesce(jsonb_agg(jsonb_build_object('id', pl.id, 'task', pl.task, 'every_days', pl.every_days, 'every_months', pl.every_months,
                     'first_due', pl.first_due, 'last_done', pl.last_done, 'next_due', pl.next_due, 'active', pl.active) order by pl.next_due), '[]'::jsonb)
                    from public.equipment_plans pl where pl.equipment_id = e.id)) order by e.active desc, e.zone, e.name)
      from public.equipment e where e.store_id = s.id), '[]'::jsonb),
    'breakdowns', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'equipment_id', b.equipment_id, 'problem', b.problem, 'urgent', b.urgent,
        'status', b.status, 'reported_at', b.reported_at, 'by', st.display_name, 'in_repair_at', b.in_repair_at, 'fixed_at', b.fixed_at,
        'status_note', b.status_note) order by (b.status = 'fixed'), b.urgent desc, b.reported_at desc)
      from public.equipment_breakdowns b left join public.staff st on st.id = b.reported_by
     where b.store_id = s.id and (b.status <> 'fixed' or b.fixed_at > now() - interval '30 days')), '[]'::jsonb),
    'services', case when v_mgr then coalesce((select jsonb_agg(jsonb_build_object('id', sv.id, 'equipment_id', sv.equipment_id, 'plan_id', sv.plan_id,
        'breakdown_id', sv.breakdown_id, 'done_on', sv.done_on, 'kind', sv.kind, 'by', st.display_name, 'technician', sv.technician, 'cost', sv.cost,
        'parts', sv.parts, 'note', sv.note, 'has_photo', sv.has_photo and exists (select 1 from public.equipment_service_photos ph where ph.service_id = sv.id and ph.expires_at > now()),
        'posted', sv.expense_id is not null) order by sv.done_on desc, sv.created_at desc)
      from public.equipment_services sv left join public.staff st on st.id = sv.done_by
     where sv.store_id = s.id and sv.done_on >= v_month and sv.done_on < (v_month + interval '1 month')::date), '[]'::jsonb) else null end,
    'cost', case when v_mgr then (select jsonb_build_object('total', coalesce(sum(sv.cost), 0),
        'posted', coalesce(sum(sv.cost) filter (where sv.expense_id is not null), 0),
        'unposted', coalesce(sum(sv.cost) filter (where sv.expense_id is null), 0))
      from public.equipment_services sv where sv.store_id = s.id and sv.done_on >= v_month and sv.done_on < (v_month + interval '1 month')::date) else null end);
end $$;

-- p = { store_id, month ('YYYY-MM') } → { expense_id, amount, services } — the month's service costs not posted yet become ONE one-off
-- shop expense (category repairs) on the day of the last of them, so the daily P&L carries them; each record is posted once
create or replace function public.post_maintenance_expense(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_month date; v_amount bigint; v_n integer; v_day date; v_exp uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'expenses are kept by the owner or a team manager' using errcode = '42501'; end if;
  if not public.equipment_enabled(s.id) then raise exception 'the maintenance log is off in this shop' using errcode = '0A000'; end if;
  begin
    v_month := to_date(p ->> 'month', 'YYYY-MM');
  exception when others then raise exception 'a month like 2026-12' using errcode = '22023';
  end;
  if v_month is null then raise exception 'a month like 2026-12' using errcode = '22023'; end if;
  perform 1 from public.equipment_services sv where sv.store_id = s.id for update;
  select coalesce(sum(sv.cost), 0), count(*), max(sv.done_on) into v_amount, v_n, v_day
    from public.equipment_services sv
   where sv.store_id = s.id and sv.expense_id is null and sv.cost > 0 and sv.done_on >= v_month and sv.done_on < (v_month + interval '1 month')::date;
  if v_amount <= 0 then raise exception 'nothing to post for this month' using errcode = '22023'; end if;
  insert into public.shop_expenses (org_id, store_id, name, category, driver, amount, on_date, from_date, note)
  values (s.org_id, s.id, left('ซ่อมบำรุงอุปกรณ์ / Maintenance ' || to_char(v_month, 'YYYY-MM'), 80), 'repairs', 'one_off', v_amount, v_day, v_day,
          v_n || ' service records')
  returning id into v_exp;
  update public.equipment_services sv set expense_id = v_exp
   where sv.store_id = s.id and sv.expense_id is null and sv.cost > 0 and sv.done_on >= v_month and sv.done_on < (v_month + interval '1 month')::date;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'shop_expenses', v_exp::text,
    jsonb_build_object('source', 'maintenance', 'month', to_char(v_month, 'YYYY-MM'), 'amount', v_amount, 'services', v_n), 'db');
  return jsonb_build_object('expense_id', v_exp, 'amount', v_amount, 'services', v_n);
end $$;

-- 06:00: a plan that became due (or is overdue) tells the managers once per due date → plans reported
create or replace function public.equipment_due_check(p_day date default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_day date := coalesce(p_day, (now() at time zone 'Asia/Bangkok')::date); r record; n integer := 0;
begin
  for r in select pl.*, e.name as eq_name from public.equipment_plans pl join public.equipment e on e.id = pl.equipment_id
            where pl.active and e.active and pl.next_due <= v_day and pl.last_notified is distinct from pl.next_due
              and public.equipment_enabled(pl.store_id) loop
    update public.equipment_plans set last_notified = r.next_due where id = r.id;
    perform public.notify_managers(r.org_id, r.store_id, jsonb_build_object('kind', 'equipment.due', 'href', '/equipment',
      'dedupe', 'eq-due:' || r.id || ':' || r.next_due,
      'title', jsonb_build_object('th', left('ถึงกำหนดบำรุงรักษา: ' || r.eq_name, 100), 'en', left('Maintenance due: ' || r.eq_name, 100)),
      'body', jsonb_build_object('th', left(r.task || ' (กำหนด ' || to_char(r.next_due, 'DD/MM/YYYY') || ')', 900),
                                 'en', left(r.task || ' (due ' || to_char(r.next_due, 'DD/MM/YYYY') || ')', 900))));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.equipment_due_check(date) from public, anon, authenticated;
grant execute on function public.equipment_due_check(date) to service_role;

revoke all on function public.save_equipment(jsonb), public.save_equipment_plan(jsonb), public.report_breakdown(jsonb), public.set_breakdown_status(jsonb),
  public.record_equipment_service(jsonb), public.equipment_service_photo(uuid), public.equipment_view(jsonb), public.post_maintenance_expense(jsonb)
  from public, anon;
grant execute on function public.save_equipment(jsonb), public.save_equipment_plan(jsonb), public.report_breakdown(jsonb), public.set_breakdown_status(jsonb),
  public.record_equipment_service(jsonb), public.equipment_service_photo(uuid), public.equipment_view(jsonb), public.post_maintenance_expense(jsonb)
  to authenticated, service_role;

-- ══ 3 · the manager's home and the hourly tidy ════════════════════════════════════════════════════════
-- "things to look at" of one shop → { fs: { overdue, failed_today } | null, eq: { overdue, open } | null } (null = module off or no right)
create or replace function public.ops_safety_home(p_store uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_today date := (now() at time zone 'Asia/Bangkok')::date; v_fs jsonb; v_eq jsonb;
begin
  if public.food_safety_enabled(p_store) and public.fs_can_manage(p_store) then
    select jsonb_build_object(
      'overdue', (select count(*) from public.food_safety_templates t cross join lateral public.fs_slots(t, v_today) sl
                   where t.store_id = p_store and t.active and sl >= t.created_at and sl + make_interval(mins => t.grace_min) < now()
                     and not exists (select 1 from public.food_safety_runs r where r.template_id = t.id and r.slot_at = sl)),
      'failed_today', (select coalesce(sum(r.failed), 0) from public.food_safety_runs r
                        where r.store_id = p_store and (r.created_at at time zone 'Asia/Bangkok')::date = v_today))
      into v_fs;
  end if;
  if public.equipment_enabled(p_store) and public.eq_can_manage(p_store) then
    select jsonb_build_object(
      'overdue', (select count(*) from public.equipment_plans pl join public.equipment e on e.id = pl.equipment_id
                   where pl.store_id = p_store and pl.active and e.active and pl.next_due <= v_today),
      'open', (select count(*) from public.equipment_breakdowns b where b.store_id = p_store and b.status <> 'fixed'))
      into v_eq;
  end if;
  return jsonb_build_object('fs', v_fs, 'eq', v_eq);
end $$;
revoke all on function public.ops_safety_home(uuid) from public, anon;
grant execute on function public.ops_safety_home(uuid) to authenticated, service_role;

-- hourly tidy: checklist photos and bills of service records past their 13 months are erased (the records stay)
create or replace function public.ops_photos_cleanup() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer; m integer;
begin
  delete from public.food_safety_photos where expires_at <= now();
  get diagnostics n = row_count;
  delete from public.equipment_service_photos where expires_at <= now();
  get diagnostics m = row_count;
  return n + m;
end $$;
revoke all on function public.ops_photos_cleanup() from public, anon, authenticated;
grant execute on function public.ops_photos_cleanup() to service_role;
