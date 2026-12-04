-- Bestie POS · migration 111 · Restaurant ops: STAFF SCHEDULING FROM THE SALES FORECAST and SUPPLIER PRICE COMPARISON (4 Dec 2026).
--  * SCHEDULE BY SALES: the shop's opening hours, the forecast window (weeks) and the shortest / longest shift are data per shop
--    (`store_labour_settings`); staffing rules are data per shop AND role (`staffing_rules`: one person per N bills an hour and / or
--    per X baht of sales an hour, a minimum and maximum while open, an optional cost per hour). `labour_history` hands the page the
--    sales before VAT and the bills (receipts) per Bangkok day and hour of the last N weeks; the page (packages/core/src/labour.ts)
--    averages the same weekday over the days that HAD sales (the rule of the stock forecast of set B and the prep plan of round 2:
--    a Saturday looks like past Saturdays, days without sales are left out), smooths it, turns it into people per role per hour and
--    covers that with shift blocks. Nothing is saved until the manager presses save: the blocks go into the existing planned shifts
--    (`save_planned_shift`, staff.manage). Viewing needs report.view (or staff.manage).
--  * SUPPLIER PRICES: every delivery (goods in, receiving a purchase order) is already a price per 1,000 base units (`stock_moves`
--    kind receive, cost_per_1000 — packs were turned into base units by `receive_stock`). `vendor_price_compare` gives per item and
--    supplier the last price and date, the quantity-weighted average of the period (90 days by default), the lowest, the number of
--    deliveries, the trend (first → last of the period), the cheapest current supplier (lowest LAST price) and what the shop would
--    have saved buying everything of the period at that price (computed, labelled as an estimate). QUOTES (`supplier_quotes`, price
--    per pack or per quantity with valid-from / to, stock.manage) are normalised the same way and flagged when a delivery of the
--    same supplier came in above the quote by more than the shop's tolerance (data, `store_vendor_settings`, 5 % by default) or
--    another supplier actually delivered cheaper than the quote. `supplier_prices` (set B) now reads the deliveries too and carries
--    the current quote, so the purchase-order form shows the latest price per supplier for each line.

-- ══ 1 · SCHEDULE BY SALES ═══════════════════════════════════════════════════════════════════════════
create table public.store_labour_settings (
  store_id        uuid primary key references public.stores (id) on delete cascade,
  org_id          uuid not null references public.orgs (id) on delete cascade,
  weeks           integer not null default 4 check (weeks between 1 and 12),        -- forecast window: the same weekday of the last N weeks
  open_hour       integer not null default 10 check (open_hour between 0 and 23),    -- Bangkok clock hour the shop opens
  close_hour      integer not null default 22 check (close_hour between 1 and 24),   -- exclusive: 22 = the last hour is 21:00–22:00
  closed_days     integer[] not null default '{}',                                   -- ISO weekdays (1 = Monday … 7) the shop is closed
  min_shift_hours integer not null default 4 check (min_shift_hours between 1 and 12),
  max_shift_hours integer not null default 8 check (max_shift_hours between 1 and 12),
  updated_at      timestamptz not null default now(),
  check (close_hour > open_hour),
  check (max_shift_hours >= min_shift_hours),
  check (closed_days <@ array[1, 2, 3, 4, 5, 6, 7])
);
create table public.staffing_rules (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.orgs (id) on delete cascade,
  store_id         uuid not null references public.stores (id) on delete cascade,
  role_id          uuid not null references public.roles (id) on delete cascade,
  bills_per_person integer check (bills_per_person is null or bills_per_person between 1 and 1000),        -- one person per N bills an hour
  sales_per_person bigint check (sales_per_person is null or sales_per_person between 100 and 100000000),  -- satang of sales an hour per person
  min_people       integer not null default 0 check (min_people between 0 and 50),                       -- while open
  max_people       integer check (max_people is null or max_people between 1 and 50),
  hourly_cost      bigint check (hourly_cost is null or hourly_cost between 0 and 10000000),             -- satang per hour (optional)
  created_at       timestamptz not null default now(),
  unique (store_id, role_id),
  check (max_people is null or max_people >= min_people)
);
alter table public.store_labour_settings enable row level security;
alter table public.staffing_rules enable row level security;
create policy store_labour_settings_read on public.store_labour_settings for select to authenticated
  using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
create policy staffing_rules_read on public.staffing_rules for select to authenticated
  using (public.can_view_finance(store_id) or public.can_manage_finance(store_id));
revoke all on public.store_labour_settings, public.staffing_rules from anon, authenticated;
grant select on public.store_labour_settings, public.staffing_rules to authenticated;

-- p = { store_id, weeks?, open_hour?, close_hour?, closed_days?, min_shift_hours?, max_shift_hours? }   (owner / staff.manage)
create or replace function public.save_labour_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_days integer[];
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'the staffing settings need staff.manage in this shop' using errcode = '42501'; end if;
  if jsonb_typeof(p -> 'closed_days') = 'array' then
    select coalesce(array_agg(distinct x::integer order by x::integer), '{}') into v_days from jsonb_array_elements_text(p -> 'closed_days') x;
  end if;
  begin
    insert into public.store_labour_settings (store_id, org_id, weeks, open_hour, close_hour, closed_days, min_shift_hours, max_shift_hours)
    values (s.id, s.org_id, coalesce((p ->> 'weeks')::integer, 4), coalesce((p ->> 'open_hour')::integer, 10), coalesce((p ->> 'close_hour')::integer, 22),
            coalesce(v_days, '{}'), coalesce((p ->> 'min_shift_hours')::integer, 4), coalesce((p ->> 'max_shift_hours')::integer, 8))
    on conflict (store_id) do update set
      weeks = coalesce((p ->> 'weeks')::integer, store_labour_settings.weeks),
      open_hour = coalesce((p ->> 'open_hour')::integer, store_labour_settings.open_hour),
      close_hour = coalesce((p ->> 'close_hour')::integer, store_labour_settings.close_hour),
      closed_days = coalesce(v_days, store_labour_settings.closed_days),
      min_shift_hours = coalesce((p ->> 'min_shift_hours')::integer, store_labour_settings.min_shift_hours),
      max_shift_hours = coalesce((p ->> 'max_shift_hours')::integer, store_labour_settings.max_shift_hours),
      updated_at = now();
  exception when check_violation or invalid_text_representation or numeric_value_out_of_range then
    raise exception 'the staffing settings are not valid' using errcode = '22023';
  end;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'store_labour_settings', s.id::text, '{}'::jsonb, 'db');
end $$;

-- p = { id?, store_id, role_id, bills_per_person?, sales_per_person?, min_people?, max_people?, hourly_cost? } → id   (owner / staff.manage)
create or replace function public.save_staffing_rule(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_id uuid := nullif(p ->> 'id', '')::uuid; v_role uuid := (p ->> 'role_id')::uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_finance(s.id) then raise exception 'staffing rules need staff.manage in this shop' using errcode = '42501'; end if;
  if not exists (select 1 from public.roles r where r.id = v_role and r.org_id = s.org_id) then raise exception 'unknown role' using errcode = '22023'; end if;
  begin
    if v_id is null then
      insert into public.staffing_rules (org_id, store_id, role_id, bills_per_person, sales_per_person, min_people, max_people, hourly_cost)
      values (s.org_id, s.id, v_role, (p ->> 'bills_per_person')::integer, (p ->> 'sales_per_person')::bigint, coalesce((p ->> 'min_people')::integer, 0),
              (p ->> 'max_people')::integer, (p ->> 'hourly_cost')::bigint)
      on conflict (store_id, role_id) do update set bills_per_person = excluded.bills_per_person, sales_per_person = excluded.sales_per_person,
        min_people = excluded.min_people, max_people = excluded.max_people, hourly_cost = excluded.hourly_cost
      returning id into v_id;
    else
      update public.staffing_rules set role_id = v_role, bills_per_person = (p ->> 'bills_per_person')::integer, sales_per_person = (p ->> 'sales_per_person')::bigint,
             min_people = coalesce((p ->> 'min_people')::integer, 0), max_people = (p ->> 'max_people')::integer, hourly_cost = (p ->> 'hourly_cost')::bigint
       where id = v_id and store_id = s.id;
      if not found then raise exception 'unknown rule' using errcode = '22023'; end if;
    end if;
  exception when check_violation or invalid_text_representation or numeric_value_out_of_range or unique_violation then
    raise exception 'the staffing rule is not valid' using errcode = '22023';
  end;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'staffing_rules', v_id::text, jsonb_build_object('role_id', v_role), 'db');
  return v_id;
end $$;
create or replace function public.delete_staffing_rule(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.staffing_rules%rowtype;
begin
  select * into r from public.staffing_rules where id = p_id;
  if not found or not public.can_manage_finance(r.store_id) then raise exception 'staffing rules need staff.manage in this shop' using errcode = '42501'; end if;
  delete from public.staffing_rules where id = r.id;
  perform public.audit_record(r.org_id, r.store_id, 'settings.change', 'staffing_rules', r.id::text, jsonb_build_object('deleted', true), 'db');
end $$;

-- p = { store_id, week_start (date), weeks? } → { weeks, from, to, days: [{ d, dow, sales, bills }], hours: [{ d, h, sales, bills }] }   (report.view or staff.manage)
-- sales = receipts' net before VAT, bills = receipts, by the Bangkok day and clock hour the receipt was ISSUED (the day a sale belongs to,
-- migration 103). The window is the N weeks before the week asked for, never today or later (an unfinished day would pull the average down).
-- Days without a receipt are simply absent: they are not counted when the page averages a weekday.
create or replace function public.labour_history(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_week date := (p ->> 'week_start')::date; v_weeks integer; v_from date; v_to date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_view_finance(s.id) or public.can_manage_finance(s.id)) then
    raise exception 'the staffing forecast needs report.view in this shop' using errcode = '42501';
  end if;
  if v_week is null then raise exception 'a week is needed' using errcode = '22023'; end if;
  v_weeks := least(greatest(coalesce((p ->> 'weeks')::integer, (select weeks from public.store_labour_settings where store_id = s.id), 4), 1), 12);
  v_to := least(v_week - 1, (now() at time zone 'Asia/Bangkok')::date - 1);
  v_from := v_week - 7 * v_weeks;
  return jsonb_build_object('weeks', v_weeks, 'from', v_from, 'to', v_to,
    'days', coalesce((
      select jsonb_agg(jsonb_build_object('d', x.d, 'dow', extract(isodow from x.d)::integer, 'sales', x.sales, 'bills', x.bills) order by x.d)
        from (select (r.issued_at at time zone 'Asia/Bangkok')::date as d, sum(r.net_before_vat)::bigint as sales, count(*)::integer as bills
                from public.receipts r
               where r.store_id = s.id and r.issued_at >= (v_from::timestamp at time zone 'Asia/Bangkok') and r.issued_at < ((v_to + 1)::timestamp at time zone 'Asia/Bangkok')
               group by 1) x), '[]'::jsonb),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object('d', x.d, 'h', x.h, 'sales', x.sales, 'bills', x.bills) order by x.d, x.h)
        from (select (r.issued_at at time zone 'Asia/Bangkok')::date as d, extract(hour from (r.issued_at at time zone 'Asia/Bangkok'))::integer as h,
                     sum(r.net_before_vat)::bigint as sales, count(*)::integer as bills
                from public.receipts r
               where r.store_id = s.id and r.issued_at >= (v_from::timestamp at time zone 'Asia/Bangkok') and r.issued_at < ((v_to + 1)::timestamp at time zone 'Asia/Bangkok')
               group by 1, 2) x), '[]'::jsonb));
end $$;
revoke all on function public.save_labour_settings(jsonb), public.save_staffing_rule(jsonb), public.delete_staffing_rule(uuid), public.labour_history(jsonb) from public, anon;
grant execute on function public.save_labour_settings(jsonb), public.save_staffing_rule(jsonb), public.delete_staffing_rule(uuid), public.labour_history(jsonb) to authenticated, service_role;

-- ══ 2 · SUPPLIER PRICE COMPARISON ═══════════════════════════════════════════════════════════════════
create table public.store_vendor_settings (
  store_id            uuid primary key references public.stores (id) on delete cascade,
  org_id              uuid not null references public.orgs (id) on delete cascade,
  quote_tolerance_bps integer not null default 500 check (quote_tolerance_bps between 0 and 5000),   -- a delivery above the quote by more than this is flagged
  updated_at          timestamptz not null default now()
);
create table public.supplier_quotes (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references public.orgs (id) on delete cascade,
  store_id      uuid not null references public.stores (id) on delete cascade,
  supplier_id   uuid not null references public.suppliers (id) on delete cascade,
  item_id       uuid not null references public.stock_items (id) on delete cascade,
  pack_id       uuid references public.stock_packs (id) on delete set null,
  price         bigint not null check (price between 1 and 10000000000),               -- satang for `per_qty` base units
  per_qty       bigint not null check (per_qty between 1 and 100000000),               -- base units the price is for (a pack's size, or 1,000 g …)
  cost_per_1000 bigint not null check (cost_per_1000 between 0 and 100000000),         -- satang per 1,000 base units, half up
  valid_from    date not null,
  valid_to      date,
  note          text check (note is null or length(note) <= 200),
  created_by    uuid references public.staff (id) on delete set null,
  created_at    timestamptz not null default now(),
  check (valid_to is null or valid_to >= valid_from)
);
create index supplier_quotes_item_idx on public.supplier_quotes (item_id, supplier_id, valid_from desc);
alter table public.store_vendor_settings enable row level security;
alter table public.supplier_quotes enable row level security;
create policy store_vendor_settings_read on public.store_vendor_settings for select to authenticated using (public.can_view_stock(store_id));
create policy supplier_quotes_read on public.supplier_quotes for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.store_vendor_settings, public.supplier_quotes from anon, authenticated;
grant select on public.store_vendor_settings, public.supplier_quotes to authenticated;

-- p = { item_id, supplier_id, price (satang), pack_id? | quantity? (base units the price is for), valid_from?, valid_to?, note? } → id   (stock.manage)
create or replace function public.save_supplier_quote(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare it public.stock_items%rowtype; pk public.stock_packs%rowtype; v_qty bigint; v_price bigint; v_cost bigint; v_id uuid; v_staff uuid; v_sup uuid := (p ->> 'supplier_id')::uuid;
begin
  select * into it from public.stock_items where id = (p ->> 'item_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_stock(it.store_id) then raise exception 'quotes need stock.manage in this shop' using errcode = '42501'; end if;
  if not exists (select 1 from public.suppliers where id = v_sup and store_id = it.store_id and deleted_at is null) then
    raise exception 'the supplier must belong to this shop' using errcode = '22023';
  end if;
  if nullif(p ->> 'pack_id', '') is not null then
    select * into pk from public.stock_packs where id = (p ->> 'pack_id')::uuid and item_id = it.id;
    if not found then raise exception 'unknown pack' using errcode = '22023'; end if;
    v_qty := pk.qty;
  else
    if coalesce(p ->> 'quantity', '') !~ '^[0-9]{1,9}$' then raise exception 'the quantity must be a whole number' using errcode = '22023'; end if;
    v_qty := (p ->> 'quantity')::bigint;
  end if;
  if v_qty < 1 or v_qty > 100000000 then raise exception 'the quantity is out of range' using errcode = '22023'; end if;
  if coalesce(p ->> 'price', '') !~ '^[0-9]{1,11}$' or (p ->> 'price')::bigint < 1 then raise exception 'the price must be whole satang' using errcode = '22023'; end if;
  v_price := (p ->> 'price')::bigint;
  v_cost := (v_price * 1000 + v_qty / 2) / v_qty;                                -- the rule of receive_stock: satang per 1,000 base units, half up
  if v_cost > 100000000 then raise exception 'the price is too high for this quantity' using errcode = '22023'; end if;
  select s.id into v_staff from public.staff s where s.org_id = it.org_id and s.user_id = auth.uid() and s.active limit 1;
  begin
    insert into public.supplier_quotes (org_id, store_id, supplier_id, item_id, pack_id, price, per_qty, cost_per_1000, valid_from, valid_to, note, created_by)
    values (it.org_id, it.store_id, v_sup, it.id, pk.id, v_price, v_qty, v_cost,
            coalesce(nullif(p ->> 'valid_from', '')::date, (now() at time zone 'Asia/Bangkok')::date), nullif(p ->> 'valid_to', '')::date,
            left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_staff)
    returning id into v_id;
  exception when check_violation then
    raise exception 'the quote dates are not valid' using errcode = '22023';
  end;
  perform public.audit_record(it.org_id, it.store_id, 'settings.change', 'supplier_quotes', v_id::text, jsonb_build_object('item_id', it.id, 'supplier_id', v_sup, 'cost_per_1000', v_cost), 'db');
  return v_id;
end $$;
create or replace function public.delete_supplier_quote(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare q public.supplier_quotes%rowtype;
begin
  select * into q from public.supplier_quotes where id = p_id;
  if not found or not public.can_manage_stock(q.store_id) then raise exception 'quotes need stock.manage in this shop' using errcode = '42501'; end if;
  delete from public.supplier_quotes where id = q.id;
  perform public.audit_record(q.org_id, q.store_id, 'settings.change', 'supplier_quotes', q.id::text, jsonb_build_object('deleted', true), 'db');
end $$;
-- p = { store_id, quote_tolerance_bps }   (stock.manage)
create or replace function public.save_vendor_settings(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_stock(s.id) then raise exception 'supplier settings need stock.manage in this shop' using errcode = '42501'; end if;
  begin
    insert into public.store_vendor_settings (store_id, org_id, quote_tolerance_bps) values (s.id, s.org_id, (p ->> 'quote_tolerance_bps')::integer)
    on conflict (store_id) do update set quote_tolerance_bps = excluded.quote_tolerance_bps, updated_at = now();
  exception when check_violation or not_null_violation or invalid_text_representation or numeric_value_out_of_range then
    raise exception 'the tolerance is not valid' using errcode = '22023';
  end;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'store_vendor_settings', s.id::text, jsonb_build_object('quote_tolerance_bps', (p ->> 'quote_tolerance_bps')::integer), 'db');
end $$;

-- every delivery of the main store with its supplier (the move's own, else the purchase order's): what the price comparison reads
create or replace function public.supplier_deliveries(p_store uuid, p_from timestamptz) returns table (item_id uuid, supplier_id uuid, qty bigint, cost_per_1000 bigint, at timestamptz)
language sql stable security definer set search_path = '' as $$
  select m.item_id, coalesce(m.supplier_id, po.supplier_id), m.qty_delta, m.cost_per_1000, m.created_at
    from public.stock_moves m left join public.purchase_orders po on po.id = m.po_id
   where m.store_id = p_store and m.kind = 'receive' and m.place_id is null and m.qty_delta > 0 and m.cost_per_1000 is not null
     and coalesce(m.supplier_id, po.supplier_id) is not null and m.created_at >= p_from
$$;
revoke all on function public.supplier_deliveries(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.supplier_deliveries(uuid, timestamptz) to service_role;

-- p = { store_id, days? (7–366, default 90) } → { days, tolerance_bps, items: [{ item_id, name, unit, bought_qty, spent, cheapest_supplier_id,
--   cheapest_cost, saving, suppliers: [{ supplier_id, name, deliveries, qty, last_cost, last_at, avg_cost, min_cost, first_cost, trend_bps,
--   quote: { id, cost_per_1000, price, per_qty, valid_from, valid_to } | null, above_quote_bps, quote_beaten_by }] }] }   (stock.view)
-- avg = quantity-weighted (what was paid ÷ what came in); trend = last vs first delivery of the period; saving = Σ over the period's deliveries
-- of (price paid − the cheapest supplier's LAST price, when higher) × quantity ÷ 1,000, rounded half up once: an estimate, not money lost.
create or replace function public.vendor_price_compare(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_days integer := least(greatest(coalesce((p ->> 'days')::integer, 90), 7), 366); v_tol integer; v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_view_stock(s.id) then raise exception 'prices need stock.view in this shop' using errcode = '42501'; end if;
  v_tol := coalesce((select quote_tolerance_bps from public.store_vendor_settings where store_id = s.id), 500);
  return jsonb_build_object('days', v_days, 'tolerance_bps', v_tol, 'items', coalesce((
    with dv as (select * from public.supplier_deliveries(s.id, now() - make_interval(days => v_days))),
    ps as (
      select d.item_id, d.supplier_id, count(*)::integer as deliveries, sum(d.qty)::bigint as qty,
             round(sum(d.qty::numeric * d.cost_per_1000) / sum(d.qty))::bigint as avg_cost, min(d.cost_per_1000) as min_cost,
             (array_agg(d.cost_per_1000 order by d.at desc))[1] as last_cost, max(d.at) as last_at,
             (array_agg(d.cost_per_1000 order by d.at))[1] as first_cost
        from dv d group by 1, 2),
    qt as (
      select distinct on (q.item_id, q.supplier_id) q.* from public.supplier_quotes q
       where q.store_id = s.id and q.valid_from <= v_today and (q.valid_to is null or q.valid_to >= v_today)
       order by q.item_id, q.supplier_id, q.valid_from desc, q.created_at desc),
    pairs as (select item_id, supplier_id from ps union select item_id, supplier_id from qt),
    cheap as (select distinct on (item_id) item_id, supplier_id, last_cost from ps order by item_id, last_cost, last_at desc),
    rw as (
      select pr.item_id, pr.supplier_id, sp.name, ps.deliveries, ps.qty, ps.avg_cost, ps.min_cost, ps.last_cost, ps.last_at, ps.first_cost, q.id as quote_id,
             q.cost_per_1000 as q_cost, q.price as q_price, q.per_qty as q_per, q.valid_from as q_from, q.valid_to as q_to,
             -- a delivery of THIS supplier since the quote started, above it by more than the tolerance: how far above (the worst one)
             (select max(round((d.cost_per_1000 - q.cost_per_1000) * 10000.0 / nullif(q.cost_per_1000, 0)))::integer from dv d
               where q.id is not null and d.item_id = pr.item_id and d.supplier_id = pr.supplier_id and (d.at at time zone 'Asia/Bangkok')::date >= q.valid_from
                 and (q.valid_to is null or (d.at at time zone 'Asia/Bangkok')::date <= q.valid_to)
                 and d.cost_per_1000 * 10000 > q.cost_per_1000 * (10000 + v_tol)) as above_bps,
             -- ANOTHER supplier actually delivered cheaper than this quote since it started: the lowest such price
             (select min(d.cost_per_1000) from dv d
               where q.id is not null and d.item_id = pr.item_id and d.supplier_id <> pr.supplier_id and (d.at at time zone 'Asia/Bangkok')::date >= q.valid_from
                 and d.cost_per_1000 < q.cost_per_1000) as beaten_by
        from pairs pr join public.suppliers sp on sp.id = pr.supplier_id
        left join ps on ps.item_id = pr.item_id and ps.supplier_id = pr.supplier_id
        left join qt q on q.item_id = pr.item_id and q.supplier_id = pr.supplier_id)
    select jsonb_agg(x.j order by (x.j ->> 'saving')::bigint desc, x.j #>> '{name,th}')
      from (select jsonb_build_object(
              'item_id', i.id, 'name', i.name, 'unit', i.unit,
              'bought_qty', coalesce((select sum(d.qty) from dv d where d.item_id = i.id), 0),
              'spent', coalesce((select round(sum(d.qty::numeric * d.cost_per_1000) / 1000) from dv d where d.item_id = i.id), 0),
              'cheapest_supplier_id', c.supplier_id, 'cheapest_cost', c.last_cost,
              'saving', coalesce((select round(sum(greatest(d.cost_per_1000 - c.last_cost, 0)::numeric * d.qty) / 1000) from dv d where d.item_id = i.id), 0),
              'suppliers', (select jsonb_agg(jsonb_build_object(
                  'supplier_id', r.supplier_id, 'name', r.name, 'deliveries', coalesce(r.deliveries, 0), 'qty', coalesce(r.qty, 0),
                  'last_cost', r.last_cost, 'last_at', r.last_at, 'avg_cost', r.avg_cost, 'min_cost', r.min_cost, 'first_cost', r.first_cost,
                  'trend_bps', case when r.deliveries >= 2 and r.first_cost > 0 then round((r.last_cost - r.first_cost) * 10000.0 / r.first_cost)::integer end,
                  'quote', case when r.quote_id is not null then jsonb_build_object('id', r.quote_id, 'cost_per_1000', r.q_cost, 'price', r.q_price, 'per_qty', r.q_per,
                                                                                    'valid_from', r.q_from, 'valid_to', r.q_to) end,
                  'above_quote_bps', r.above_bps, 'quote_beaten_by', r.beaten_by)
                order by r.last_cost nulls last, r.name) from rw r where r.item_id = i.id)) as j
              from public.stock_items i left join cheap c on c.item_id = i.id
             where i.store_id = s.id and i.deleted_at is null and exists (select 1 from pairs pr where pr.item_id = i.id)) x), '[]'::jsonb));
end $$;
revoke all on function public.save_supplier_quote(jsonb), public.delete_supplier_quote(uuid), public.save_vendor_settings(jsonb), public.vendor_price_compare(jsonb) from public, anon;
grant execute on function public.save_supplier_quote(jsonb), public.delete_supplier_quote(uuid), public.save_vendor_settings(jsonb), public.vendor_price_compare(jsonb) to authenticated, service_role;

-- set B's price list, now from every delivery (goods in AND purchase orders) plus the current quote:
-- [{ item_id, supplier_id, supplier_name, cost_per_1000 | null (only a quote), at | null, quote_cost | null }]   (stock.view)
create or replace function public.supplier_prices(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_view_stock(s.id) then raise exception 'prices need stock.view in this shop' using errcode = '42501'; end if;
  return coalesce((
    with actual as (
      select item_id, supplier_id, cost_per_1000, at from public.supplier_deliveries(s.id, '-infinity'::timestamptz)
      union all
      select l.item_id, po.supplier_id, l.cost_per_1000, coalesce(po.received_at, po.updated_at)
        from public.purchase_order_lines l join public.purchase_orders po on po.id = l.po_id
       where po.store_id = s.id and l.qty_received > 0),
    last as (select distinct on (item_id, supplier_id) item_id, supplier_id, cost_per_1000, at from actual order by item_id, supplier_id, at desc),
    qt as (select distinct on (q.item_id, q.supplier_id) q.item_id, q.supplier_id, q.cost_per_1000 from public.supplier_quotes q
            where q.store_id = s.id and q.valid_from <= v_today and (q.valid_to is null or q.valid_to >= v_today)
            order by q.item_id, q.supplier_id, q.valid_from desc, q.created_at desc),
    pairs as (select item_id, supplier_id from last union select item_id, supplier_id from qt)
    select jsonb_agg(jsonb_build_object('item_id', pr.item_id, 'supplier_id', pr.supplier_id, 'supplier_name', sp.name, 'cost_per_1000', l.cost_per_1000,
                                        'at', l.at, 'quote_cost', q.cost_per_1000) order by pr.item_id, coalesce(l.cost_per_1000, q.cost_per_1000))
      from pairs pr join public.suppliers sp on sp.id = pr.supplier_id and sp.deleted_at is null
      left join last l on l.item_id = pr.item_id and l.supplier_id = pr.supplier_id
      left join qt q on q.item_id = pr.item_id and q.supplier_id = pr.supplier_id), '[]'::jsonb);
end $$;
revoke all on function public.supplier_prices(jsonb) from public, anon;
grant execute on function public.supplier_prices(jsonb) to authenticated, service_role;
