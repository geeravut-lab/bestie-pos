-- Migration 94 — the till redesign (owner order 2 Dec 2026, "do steps 1–5").
-- (1) A table can be placed on a real floor plan: position, size, shape and rotation (null position = not placed yet,
--     the till then shows it in the simple grid). Written like any other table field (menu.edit, existing RLS).
-- (2) Menu categories get a SECTION (a two-level menu: Food → Soups) and an optional display SCHEDULE
--     (days of the week + a Bangkok time window, e.g. breakfast 07:00–11:00). Both are data, shape-guarded here.
--     The schedule only decides what the till / guest pages SHOW; it is not a price or a permission.
-- (1b) A bill remembers when its check was printed for the guests (floor-plan status "waiting to pay").
-- (3) The guest menu (table QR, kiosk, online order) returns both so the guest pages group and hide the same way.

-- ── (1) floor plan ─────────────────────────────────────────────────────────────
alter table public.dining_tables
  add column pos_x integer check (pos_x between 0 and 2000),
  add column pos_y integer check (pos_y between 0 and 3000),
  add column width integer not null default 120 check (width between 40 and 600),
  add column height integer not null default 120 check (height between 40 and 600),
  add column shape text not null default 'rect' check (shape in ('rect', 'round', 'sofa', 'bar')),
  add column rotation integer not null default 0 check (rotation in (0, 90, 180, 270));
alter table public.dining_tables
  add constraint dining_tables_pos_pair check ((pos_x is null) = (pos_y is null));

-- When the bill (check) was last printed for the guests: the floor plan shows the table as "bill printed, waiting to pay".
-- A plain header field the till writes like covers / table (offline, outbox); it is not a receipt and moves no money.
alter table public.orders add column bill_printed_at timestamptz;

-- ── (2) sections and schedules ─────────────────────────────────────────────────
-- A section label is {th (required), en?} like every menu name; categories with the same Thai label are one section.
create or replace function public.menu_section_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and (select count(*) from jsonb_object_keys(p) k where k not in ('th', 'en')) = 0
    and jsonb_typeof(p -> 'th') = 'string' and length(btrim(p ->> 'th')) between 1 and 40
    and (p -> 'en' is null or (jsonb_typeof(p -> 'en') = 'string' and length(p ->> 'en') <= 40))
  )
$$;

-- {days: [1..7] (ISO, Monday = 1; at least one), from: 'HH:MM', to: 'HH:MM'} — 'to' may be before 'from' (crosses midnight).
create or replace function public.menu_schedule_ok(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare d jsonb;
begin
  if p is null then return true; end if;
  if jsonb_typeof(p) <> 'object' then return false; end if;
  if (select count(*) from jsonb_object_keys(p) k where k not in ('days', 'from', 'to')) > 0 then return false; end if;
  if jsonb_typeof(p -> 'days') <> 'array' or jsonb_array_length(p -> 'days') not between 1 and 7 then return false; end if;
  for d in select value from jsonb_array_elements(p -> 'days') loop
    if jsonb_typeof(d) <> 'number' or (d #>> '{}')::numeric not in (1, 2, 3, 4, 5, 6, 7) then return false; end if;
  end loop;
  if jsonb_typeof(p -> 'from') <> 'string' or jsonb_typeof(p -> 'to') <> 'string' then return false; end if;
  if (p ->> 'from') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or (p ->> 'to') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then return false; end if;
  if (p ->> 'from') = (p ->> 'to') then return false; end if;
  return true;
end $$;

-- the CHECK constraints below run these as the person who writes the row (the menu editor), so they need EXECUTE
grant execute on function public.menu_section_ok(jsonb), public.menu_schedule_ok(jsonb) to authenticated, service_role;

alter table public.menu_categories
  add column section jsonb check (public.menu_section_ok(section)),
  add column schedule jsonb check (public.menu_schedule_ok(schedule));

-- ── (3) the guest menu carries both ────────────────────────────────────────────
do $$
declare r record; src text; dst text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname = 'guest_menu' loop
    src := pg_get_functiondef(r.oid);
    dst := replace(src, $a$jsonb_build_object('id', c.id, 'name', c.name)$a$,
      $a$jsonb_build_object('id', c.id, 'name', c.name, 'section', c.section, 'schedule', c.schedule)$a$);
    if dst = src then raise exception 'migration 94: guest_menu not changed'; end if;
    execute dst;
  end loop;
end $$;
