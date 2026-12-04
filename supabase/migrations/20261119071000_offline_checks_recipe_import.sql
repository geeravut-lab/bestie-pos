-- Bestie POS · migration 116 · two leftovers of the 4 Dec batch.
--  1. Food-safety checks filled with no signal. A run is kept on the device and replayed through the outbox with its client id
--     (submit_food_safety_run already returns the first answer for a repeated id, so a lost answer never makes a second run).
--     New: the run may carry the moment it was FILLED on the device (`filled_at`). The server uses it for the due-time window
--     and for "on time" only when it is believable — within the last 48 hours and not in the future (5 minutes of clock drift
--     are forgiven, and it is never later than now); otherwise the server's own time is used, exactly as before. The run keeps
--     both moments: `filled_at` (what the checks were timed by) and `created_at` (when it reached the server), so the record
--     shows a check that was sent later. A photo item still needs signal (the device never queues a photo).
--  2. Recipes imported from a CSV file: `import_recipes` replaces the recipe of every dish listed in the file, in one
--     transaction (stock.manage), audited as `settings.change`. Dishes the file does not list are never touched.

-- ══ 1 · FOOD-SAFETY CHECKS FILLED OFFLINE ══════════════════════════════════════════════════════════════════════════════════
alter table public.food_safety_runs add column if not exists filled_at timestamptz;   -- null = filled when it reached the server
comment on column public.food_safety_runs.filled_at is
  'When the check was filled on the device (bounded by the server: last 48 h, never in the future); created_at = when it arrived';

-- the moment a run counts as filled: the device's time when believable, else now()
create or replace function public.fs_filled_at(p jsonb) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare v timestamptz;
begin
  begin
    v := nullif(btrim(coalesce(p ->> 'filled_at', '')), '')::timestamptz;
  exception when others then
    return now();
  end;
  if v is null or v < now() - interval '48 hours' or v > now() + interval '5 minutes' then return now(); end if;
  return least(v, now());
end $$;
revoke all on function public.fs_filled_at(jsonb) from public, anon;
grant execute on function public.fs_filled_at(jsonb) to authenticated, service_role;

-- submit_food_safety_run and food_safety_log are patched from their current bodies (every replacement must apply)
do $$
declare d text; n text;
  procedure_step text;
begin
  select pg_get_functiondef('public.submit_food_safety_run(jsonb)'::regprocedure) into d;
  n := d;
  procedure_step := 'declare';
  n := replace(n, 'v_slot timestamptz := nullif(p ->> ''slot_at'', '''')::timestamptz;',
                  'v_slot timestamptz := nullif(p ->> ''slot_at'', '''')::timestamptz; v_at timestamptz := public.fs_filled_at(p);');
  if n = d then raise exception 'submit_food_safety_run: % not patched', procedure_step; end if;
  d := n; procedure_step := 'window';
  n := replace(n, 'if v_slot > now() + interval ''4 hours'' or v_slot < now() - interval ''36 hours''',
                  'if v_slot > v_at + interval ''4 hours'' or v_slot < v_at - interval ''36 hours''');
  if n = d then raise exception 'submit_food_safety_run: % not patched', procedure_step; end if;
  d := n; procedure_step := 'days';
  n := replace(n, 'generate_series((now() at time zone ''Asia/Bangkok'')::date - 1, (now() at time zone ''Asia/Bangkok'')::date, interval ''1 day'')',
                  'generate_series((v_at at time zone ''Asia/Bangkok'')::date - 1, (v_at at time zone ''Asia/Bangkok'')::date, interval ''1 day'')');
  if n = d then raise exception 'submit_food_safety_run: % not patched', procedure_step; end if;
  d := n; procedure_step := 'on time';
  n := replace(n, 'case when v_slot is not null then now() <= v_slot + make_interval(mins => t.grace_min) end',
                  'case when v_slot is not null then v_at <= v_slot + make_interval(mins => t.grace_min) end');
  if n = d then raise exception 'submit_food_safety_run: % not patched', procedure_step; end if;
  d := n; procedure_step := 'columns';
  n := replace(n, 'note, staff_id, created_by)', 'note, staff_id, created_by, filled_at)');
  if n = d then raise exception 'submit_food_safety_run: % not patched', procedure_step; end if;
  d := n; procedure_step := 'values';
  n := replace(n, 'v_staff, auth.uid())', 'v_staff, auth.uid(), v_at)');
  if n = d then raise exception 'submit_food_safety_run: % not patched', procedure_step; end if;
  if position('now() <=' in n) > 0 then raise exception 'submit_food_safety_run still times a check by now()'; end if;
  execute n;

  select pg_get_functiondef('public.food_safety_log(jsonb)'::regprocedure) into d;
  n := replace(d, '''at'', r.created_at,', '''at'', coalesce(r.filled_at, r.created_at), ''received_at'', r.created_at,');
  n := replace(n, 'order by r.created_at desc), ''[]''::jsonb)', 'order by coalesce(r.filled_at, r.created_at) desc), ''[]''::jsonb)');
  n := replace(n, '(r.created_at at time zone ''Asia/Bangkok'')::date between v_from and v_to',
                  '(coalesce(r.filled_at, r.created_at) at time zone ''Asia/Bangkok'')::date between v_from and v_to');
  if position('received_at' in n) = 0 or position('order by coalesce(r.filled_at' in n) = 0
     or position('(coalesce(r.filled_at, r.created_at) at time zone' in n) = 0 then
    raise exception 'food_safety_log was not patched';
  end if;
  execute n;
end $$;

-- ══ 2 · RECIPES FROM A CSV FILE ════════════════════════════════════════════════════════════════════════════════════════════
-- p = { store_id, dishes: [{ menu_item_id, lines: [{ item_id, quantity, yield_bps? }] }] } → { dishes, lines, replaced }
-- quantity = usable base units (g / ml / pcs) per ONE portion, as on the recipe screen; yield_bps = this dish's usable share
-- of the ingredient (100–10000, null = the ingredient's own). The file is the recipe: each listed dish's lines are REPLACED,
-- so importing the same file twice gives the same recipes (adding would double them, and a dish + ingredient is unique).
-- Everything is checked before anything is written; any problem refuses the whole file (the screen checks the same first).
create or replace function public.import_recipes(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.stores%rowtype;
  d jsonb;
  l jsonb;
  v_dish uuid;
  v_dishes integer := 0;
  v_lines integer := 0;
  v_replaced integer := 0;
begin
  select * into s from public.stores where id = nullif(p ->> 'store_id', '')::uuid and deleted_at is null;
  if not found or not public.can_manage_stock(s.id) then
    raise exception 'importing recipes needs stock.manage in this shop' using errcode = '42501';
  end if;
  if jsonb_typeof(p -> 'dishes') is distinct from 'array' or jsonb_array_length(p -> 'dishes') not between 1 and 500 then
    raise exception '1 to 500 dishes' using errcode = '22023';
  end if;
  -- check everything first
  for d in select * from jsonb_array_elements(p -> 'dishes') loop
    if jsonb_typeof(d) is distinct from 'object' or coalesce(d ->> 'menu_item_id', '') !~ '^[0-9a-fA-F-]{36}$'
       or not exists (select 1 from public.menu_items m where m.id = (d ->> 'menu_item_id')::uuid and m.store_id = s.id and m.deleted_at is null) then
      raise exception 'not a dish of this shop' using errcode = '22023';
    end if;
    if jsonb_typeof(d -> 'lines') is distinct from 'array' or jsonb_array_length(d -> 'lines') not between 1 and 60 then
      raise exception 'a dish needs 1 to 60 ingredients' using errcode = '22023';
    end if;
    for l in select * from jsonb_array_elements(d -> 'lines') loop
      if jsonb_typeof(l) is distinct from 'object' or coalesce(l ->> 'item_id', '') !~ '^[0-9a-fA-F-]{36}$'
         or not exists (select 1 from public.stock_items i where i.id = (l ->> 'item_id')::uuid and i.store_id = s.id and i.deleted_at is null) then
        raise exception 'not a stock item of this shop' using errcode = '22023';
      end if;
      if coalesce(l ->> 'quantity', '') !~ '^[0-9]{1,9}$' or (l ->> 'quantity')::bigint not between 1 and 100000000 then
        raise exception 'a quantity is a whole number of base units' using errcode = '22023';
      end if;
      if nullif(l ->> 'yield_bps', '') is not null
         and (l ->> 'yield_bps' !~ '^[0-9]{1,5}$' or (l ->> 'yield_bps')::integer not between 100 and 10000) then
        raise exception 'the usable share is 1 to 100 %%' using errcode = '22023';
      end if;
    end loop;
    if (select count(distinct x ->> 'item_id') from jsonb_array_elements(d -> 'lines') x) <> jsonb_array_length(d -> 'lines') then
      raise exception 'an ingredient appears twice in one dish' using errcode = '22023';
    end if;
  end loop;
  if (select count(distinct x ->> 'menu_item_id') from jsonb_array_elements(p -> 'dishes') x) <> jsonb_array_length(p -> 'dishes') then
    raise exception 'a dish appears twice' using errcode = '22023';
  end if;
  if (select sum(jsonb_array_length(x -> 'lines')) from jsonb_array_elements(p -> 'dishes') x) > 5000 then
    raise exception 'at most 5,000 recipe lines' using errcode = '22023';
  end if;
  -- then write: each listed dish's recipe is replaced
  for d in select * from jsonb_array_elements(p -> 'dishes') loop
    v_dish := (d ->> 'menu_item_id')::uuid;
    if exists (select 1 from public.recipe_lines r where r.menu_item_id = v_dish) then v_replaced := v_replaced + 1; end if;
    delete from public.recipe_lines where menu_item_id = v_dish;
    insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity, yield_bps)
    select s.org_id, s.id, v_dish, (x ->> 'item_id')::uuid, (x ->> 'quantity')::bigint, nullif(x ->> 'yield_bps', '')::integer
      from jsonb_array_elements(d -> 'lines') x;
    v_dishes := v_dishes + 1;
    v_lines := v_lines + jsonb_array_length(d -> 'lines');
  end loop;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'recipe_lines', null,
    jsonb_build_object('import', 'csv', 'dishes', v_dishes, 'lines', v_lines, 'replaced', v_replaced), 'db');
  return jsonb_build_object('dishes', v_dishes, 'lines', v_lines, 'replaced', v_replaced);
end $$;
revoke all on function public.import_recipes(jsonb) from public, anon;
grant execute on function public.import_recipes(jsonb) to authenticated, service_role;
