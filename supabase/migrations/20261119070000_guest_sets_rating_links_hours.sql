-- Bestie POS · migration 115 · SET PARTS FOR GUESTS, RATING LINKS PER BILL, OPENING HOURS PAST MIDNIGHT (4 Dec 2026, leftovers).
--
--  1. SET PARTS ON THE GUEST BILL: since migration 109 every order line carries `parts`, a frozen snapshot of the dishes inside a set
--     (name, quantity per set, station). `guest_bill` (the table page's running bill) now hands them out as `parts: [{ name, quantity }]`
--     (no station, no price), and so does the new kiosk / online-order status below. The staff receipt reads the same snapshot from
--     the order line (the receipt row itself holds no lines: its lines ARE the order's lines, frozen once sent / paid).
--
--  2. A RATING LINK PER PAID BILL: the table page lets a guest rate the dishes of their table (migration 110), but a kiosk is a shared
--     screen and an online order has no table, so those pages could not rate. A rating link is a random token for ONE paid bill, made
--     on demand (only its SHA-256 is stored, `bill_rating_links`), valid until 24 hours after the bill was paid. It opens
--     `/rate/<token>`: the bill's sent / served dishes, each rated once — the same append-only `dish_ratings`, the same 1–5 stars
--     and 200-character comment, the same "skipped, never an error" replay rule, at most 40 guest ratings per bill per 10 minutes,
--     and only while the shop's guest stars are on (`dish_rating_settings.guest_on`). Links are made by:
--       - the kiosk / online-order page after its order was paid: it holds the order id it placed, and the database checks that the
--         order was placed from THAT page (`guest_submissions`) before it tells its state or makes a link (`guest_order_status`,
--         `guest_order_rate_link`, service role);
--       - staff on the receipt screen ("Show the rating QR", `create_rating_link`: order.create or payment.take in the shop);
--       - the printed receipt, when the shop switched `receipt_qr` on (off by default; `set_rating_receipt_qr`, owner / menu.edit,
--         audited). At most 20 links per bill.
--
--  3. OPENING HOURS PAST MIDNIGHT in the staffing forecast (migration 111): `close_hour` may now run to 30 (= 06:00 the next morning),
--     e.g. open 17, close 26 = 17:00–02:00. Hours after midnight belong to the business day that opened them: `labour_history`
--     buckets a receipt issued at 01:30 on Sunday as Saturday, hour 25 (core mirror: `businessSlot` in packages/core/src/labour.ts),
--     and the page's forecast, people per hour and shift blocks run over hours open … close of that business day.

-- ══ 1 · SET PARTS ON THE GUEST BILL ═════════════════════════════════════════════════════════════════
-- the parts snapshot as a guest may see it: [{ name, quantity }] in the set's order ([] for a line that is not a set)
create or replace function public.guest_line_parts(p_parts jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(p_parts) = 'array' then coalesce((
    select jsonb_agg(jsonb_build_object('name', x -> 'name',
                                        'quantity', case when coalesce(x ->> 'quantity', '') ~ '^[0-9]{1,2}$' then (x ->> 'quantity')::integer else 1 end)
                     order by ord)
      from jsonb_array_elements(p_parts) with ordinality t(x, ord)
     where jsonb_typeof(x -> 'name') = 'object'), '[]'::jsonb) else '[]'::jsonb end
$$;
revoke all on function public.guest_line_parts(jsonb) from public, anon, authenticated;
grant execute on function public.guest_line_parts(jsonb) to service_role;

-- what is on the table's bill right now (names, quantities, kitchen state, a set's dishes; no prices of other people's choices)
create or replace function public.guest_bill(p_token text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with t as (select t.id, t.store_id from public.dining_tables t where t.qr_token = p_token and t.deleted_at is null and t.active),
  o as (
    select ord.id from public.orders ord
     where ord.table_id = (select id from t) and ord.status not in ('paid', 'void')
     order by ord.created_at limit 1)
  select jsonb_build_object(
    'order_id', (select id from o),
    'lines', coalesce((select jsonb_agg(jsonb_build_object(
          'name', l.name, 'quantity', l.quantity, 'status', l.status,
          'amount', l.unit_price::bigint * l.quantity, 'parts', public.guest_line_parts(l.parts)) order by l.created_at)
        from public.order_lines l where l.order_id = (select id from o) and l.status <> 'void'), '[]'::jsonb))
$$;
revoke all on function public.guest_bill(text) from public, anon, authenticated;
grant execute on function public.guest_bill(text) to service_role;

-- ══ 2 · RATING LINKS ═══════════════════════════════════════════════════════════════════════════════
alter table public.dish_rating_settings add column receipt_qr boolean not null default false;  -- print a rating QR on the receipt

-- the shop's rule (defaults when the shop never saved one) — re-made because the row now has one more column
create or replace function public.dish_rating_rule(p_store uuid) returns public.dish_rating_settings
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select d from public.dish_rating_settings d where d.store_id = p_store),
    (select row(s.id, s.org_id, 350, 5, true, now(), false)::public.dish_rating_settings from public.stores s where s.id = p_store))
$$;
revoke all on function public.dish_rating_rule(uuid) from public, anon, authenticated;
grant execute on function public.dish_rating_rule(uuid) to service_role;

-- p = { store_id, on } — print a rating QR on paper receipts (owner or menu.edit; audited)
create or replace function public.set_rating_receipt_qr(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'menu.edit'))) then
    raise exception 'the rating QR on receipts needs menu.edit in this shop' using errcode = '42501';
  end if;
  if jsonb_typeof(p -> 'on') is distinct from 'boolean' then raise exception 'on must be true or false' using errcode = '22023'; end if;
  insert into public.dish_rating_settings (store_id, org_id, receipt_qr) values (s.id, s.org_id, (p ->> 'on')::boolean)
  on conflict (store_id) do update set receipt_qr = excluded.receipt_qr, updated_at = now();
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'dish_rating_settings', s.id::text,
    jsonb_build_object('receipt_qr', (p ->> 'on')::boolean), 'db');
end $$;
revoke all on function public.set_rating_receipt_qr(jsonb) from public, anon;
grant execute on function public.set_rating_receipt_qr(jsonb) to authenticated, service_role;

create table public.bill_rating_links (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),   -- SHA-256 of the token; the token itself is never stored
  org_id     uuid not null references public.orgs (id) on delete cascade,
  store_id   uuid not null references public.stores (id) on delete cascade,
  order_id   uuid not null references public.orders (id) on delete cascade,
  made_by    text not null check (made_by in ('guest', 'staff', 'receipt')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index bill_rating_links_order_idx on public.bill_rating_links (order_id);
alter table public.bill_rating_links enable row level security;
revoke all on public.bill_rating_links from anon, authenticated;
grant all on public.bill_rating_links to service_role;

-- when a paid bill stops taking ratings by link (24 hours after it was paid); null for a bill that is not paid
create or replace function public.rating_link_until(o public.orders) returns timestamptz
language sql stable set search_path = '' as $$
  select case when o.status = 'paid' then coalesce(o.closed_at, o.updated_at) + interval '24 hours' end
$$;
revoke all on function public.rating_link_until(public.orders) from public, anon, authenticated;
grant execute on function public.rating_link_until(public.orders) to service_role;

-- make a link for a paid bill (internal; the callers below check who may ask) → { token, expires_at }
create or replace function public.rating_link_mint(p_order uuid, p_by text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype; v_token text; v_until timestamptz;
begin
  -- one bill at a time, so two presses cannot both pass the cap
  select * into o from public.orders where id = p_order for update;
  if not found then raise exception 'bill not found' using errcode = 'P0002'; end if;
  if not (public.dish_rating_rule(o.store_id)).guest_on then
    raise exception 'dish ratings are switched off in this shop' using errcode = '0A000';
  end if;
  v_until := public.rating_link_until(o);
  if v_until is null or v_until <= now() then
    raise exception 'a rating link is only for a bill paid in the last 24 hours' using errcode = '55000';
  end if;
  if (select count(*) from public.bill_rating_links where order_id = o.id) >= 20 then
    raise exception 'too many rating links for this bill' using errcode = '54000';
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '');
  insert into public.bill_rating_links (token_hash, org_id, store_id, order_id, made_by, expires_at)
  values (encode(sha256(convert_to(v_token, 'utf8')), 'hex'), o.org_id, o.store_id, o.id, p_by, v_until);
  return jsonb_build_object('token', v_token, 'expires_at', v_until);
end $$;
revoke all on function public.rating_link_mint(uuid, text) from public, anon, authenticated;
grant execute on function public.rating_link_mint(uuid, text) to service_role;

-- staff: p = { order_id, printed? } → { token, expires_at }  (order.create or payment.take in the bill's shop)
create or replace function public.create_rating_link(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype;
begin
  if coalesce(p ->> 'order_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'a bill is needed' using errcode = '22023';
  end if;
  select * into o from public.orders where id = (p ->> 'order_id')::uuid;
  if not found or not public.can_access_store(o.org_id, o.store_id)
     or not (public.is_org_owner(o.org_id) or public.has_permission(o.org_id, 'order.create') or public.has_permission(o.org_id, 'payment.take')) then
    raise exception 'a rating link needs order.create or payment.take in this shop' using errcode = '42501';
  end if;
  return public.rating_link_mint(o.id, case when coalesce((p ->> 'printed')::boolean, false) then 'receipt' else 'staff' end);
end $$;
revoke all on function public.create_rating_link(jsonb) from public, anon;
grant execute on function public.create_rating_link(jsonb) to authenticated, service_role;

-- the order a kiosk / online-order page placed (null when the page did not place that order)
create or replace function public.guest_page_order(p_token text, p_order uuid) returns public.orders
language sql stable security definer set search_path = '' as $$
  select o.* from public.dining_tables t
    join public.guest_submissions g on g.table_id = t.id and g.order_id = p_order
    join public.orders o on o.id = g.order_id
   where t.qr_token = p_token and t.deleted_at is null and t.kind in ('kiosk', 'web')
   limit 1
$$;
revoke all on function public.guest_page_order(text, uuid) from public, anon, authenticated;
grant execute on function public.guest_page_order(text, uuid) to service_role;

-- the kiosk / online-order page asks about the order it placed:
-- → null | { order_id, number, status: open | paid | void, lines: [{ name, quantity, status, amount, parts }], rate: boolean }
create or replace function public.guest_order_status(p_token text, p_order uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare o public.orders;
begin
  o := public.guest_page_order(p_token, p_order);
  if o.id is null then return null; end if;
  return jsonb_build_object('order_id', o.id, 'number', o.number,
    'status', case o.status when 'paid' then 'paid' when 'void' then 'void' else 'open' end,
    'lines', coalesce((select jsonb_agg(jsonb_build_object(
          'name', l.name, 'quantity', l.quantity, 'status', l.status,
          'amount', l.unit_price::bigint * l.quantity, 'parts', public.guest_line_parts(l.parts)) order by l.created_at)
        from public.order_lines l where l.order_id = o.id and l.status <> 'void'), '[]'::jsonb),
    'rate', coalesce(public.rating_link_until(o) > now(), false) and (public.dish_rating_rule(o.store_id)).guest_on);
end $$;
revoke all on function public.guest_order_status(text, uuid) from public, anon, authenticated;
grant execute on function public.guest_order_status(text, uuid) to service_role;

-- … and a rating link for it once it is paid → { token, expires_at }
create or replace function public.guest_order_rate_link(p_token text, p_order uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders;
begin
  o := public.guest_page_order(p_token, p_order);
  if o.id is null then raise exception 'order not found' using errcode = 'P0002'; end if;
  return public.rating_link_mint(o.id, 'guest');
end $$;
revoke all on function public.guest_order_rate_link(text, uuid) from public, anon, authenticated;
grant execute on function public.guest_order_rate_link(text, uuid) to service_role;

-- the rating page `/rate/<token>`:
-- → null (no such link) | { enabled: false, expired, store_name, number } | { enabled: true, expired: false, store_name, number, expires_at,
--   lines: [{ id, name, quantity, rated, parts }] }
create or replace function public.guest_rate_link_lines(p_token text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare k public.bill_rating_links%rowtype; o public.orders%rowtype; v_store text;
begin
  select * into k from public.bill_rating_links where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'utf8')), 'hex');
  if not found then return null; end if;
  select * into o from public.orders where id = k.order_id;
  select s.name into v_store from public.stores s where s.id = k.store_id;
  if k.expires_at <= now() or not (public.dish_rating_rule(k.store_id)).guest_on then
    return jsonb_build_object('enabled', false, 'expired', k.expires_at <= now(), 'store_name', v_store, 'number', o.number, 'lines', '[]'::jsonb);
  end if;
  return jsonb_build_object('enabled', true, 'expired', false, 'store_name', v_store, 'number', o.number, 'expires_at', k.expires_at,
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'quantity', l.quantity,
                                          'rated', exists (select 1 from public.dish_ratings d where d.order_line_id = l.id),
                                          'parts', public.guest_line_parts(l.parts))
                       order by l.created_at, l.id)
        from (select * from public.order_lines x
               where x.order_id = o.id and x.item_id is not null and x.status in ('sent', 'ready', 'served')
               order by x.created_at, x.id limit 60) l), '[]'::jsonb));
end $$;
revoke all on function public.guest_rate_link_lines(text) from public, anon, authenticated;
grant execute on function public.guest_rate_link_lines(text) to service_role;

-- p = { ratings: [{ line_id, rating 1–5, comment? ≤ 200 }] (1–30) } → { saved, skipped }. The table page's rules: a line already rated,
-- or one that is not a sent / served dish of THIS bill, is skipped (never an error); ≤ 40 guest ratings per bill per 10 minutes.
create or replace function public.guest_rate_link_dishes(p_token text, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  k public.bill_rating_links%rowtype; o public.orders%rowtype; r jsonb; l public.order_lines%rowtype;
  v_saved integer := 0; v_skipped integer := 0; v_comment text; n integer;
begin
  if jsonb_typeof(p -> 'ratings') is distinct from 'array' or jsonb_array_length(p -> 'ratings') not between 1 and 30 then
    raise exception 'invalid ratings' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(p -> 'ratings') loop
    if jsonb_typeof(r) <> 'object' or coalesce(r ->> 'line_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or coalesce(r ->> 'rating', '') !~ '^[1-5]$' or (r ? 'comment' and jsonb_typeof(r -> 'comment') not in ('string', 'null')) then
      raise exception 'invalid ratings' using errcode = '22023';
    end if;
  end loop;
  select * into k from public.bill_rating_links where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'utf8')), 'hex');
  if not found then raise exception 'rating link not found' using errcode = 'P0002'; end if;
  if k.expires_at <= now() then raise exception 'the rating link has expired' using errcode = '55000'; end if;
  if not (public.dish_rating_rule(k.store_id)).guest_on then
    raise exception 'dish ratings are switched off in this shop' using errcode = '0A000';
  end if;
  -- one bill at a time, so two phones with links of one bill cannot both pass the limit
  select * into o from public.orders where id = k.order_id for update;
  select count(*) into n from public.dish_ratings where order_id = o.id and source = 'guest' and created_at > now() - interval '10 minutes';
  if n + jsonb_array_length(p -> 'ratings') > 40 then raise exception 'too many ratings' using errcode = '53400'; end if;
  for r in select * from jsonb_array_elements(p -> 'ratings') loop
    select * into l from public.order_lines x
     where x.id = (r ->> 'line_id')::uuid and x.order_id = o.id and x.item_id is not null and x.status in ('sent', 'ready', 'served');
    if not found then v_skipped := v_skipped + 1; continue; end if;
    v_comment := nullif(left(regexp_replace(btrim(coalesce(r ->> 'comment', '')), '[[:cntrl:]]', ' ', 'g'), 200), '');
    insert into public.dish_ratings (org_id, store_id, order_id, order_line_id, item_id, table_id, rating, comment, source)
    values (o.org_id, o.store_id, o.id, l.id, l.item_id, o.table_id, (r ->> 'rating')::smallint, v_comment, 'guest')
    on conflict (order_line_id) do nothing;
    if found then v_saved := v_saved + 1; else v_skipped := v_skipped + 1; end if;
  end loop;
  return jsonb_build_object('saved', v_saved, 'skipped', v_skipped);
end $$;
revoke all on function public.guest_rate_link_dishes(text, jsonb) from public, anon, authenticated;
grant execute on function public.guest_rate_link_dishes(text, jsonb) to service_role;

-- ══ 3 · OPENING HOURS PAST MIDNIGHT ═════════════════════════════════════════════════════════════════
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.store_labour_settings'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%close_hour%' loop
    execute format('alter table public.store_labour_settings drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.store_labour_settings
  add constraint store_labour_settings_close_hour_range check (close_hour between 1 and 30),          -- 26 = 02:00 the next morning
  add constraint store_labour_settings_open_close check (close_hour > open_hour and close_hour - open_hour <= 24);

-- p = { store_id, week_start (date), weeks? } → { weeks, from, to, shift, days: [{ d, dow, sales, bills }], hours: [{ d, h, sales, bills }] }
-- As migration 111, but by BUSINESS day: when the shop closes after midnight (close_hour > 24) a receipt issued before close_hour − 24
-- o'clock belongs to the day before, as hour 24 + its clock hour (01:30 on Sunday = Saturday, hour 25). `shift` = close_hour − 24 (0 when
-- the shop closes by midnight, which gives exactly the old answer). Mirror: businessSlot (packages/core/src/labour.ts).
create or replace function public.labour_history(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_week date := (p ->> 'week_start')::date; v_weeks integer; v_from date; v_to date; v_shift integer; v_off interval;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_view_finance(s.id) or public.can_manage_finance(s.id)) then
    raise exception 'the staffing forecast needs report.view in this shop' using errcode = '42501';
  end if;
  if v_week is null then raise exception 'a week is needed' using errcode = '22023'; end if;
  v_weeks := least(greatest(coalesce((p ->> 'weeks')::integer, (select weeks from public.store_labour_settings where store_id = s.id), 4), 1), 12);
  v_shift := greatest(0, coalesce((select close_hour from public.store_labour_settings where store_id = s.id), 22) - 24);
  v_off := make_interval(hours => v_shift);
  v_to := least(v_week - 1, (now() at time zone 'Asia/Bangkok')::date - 1);
  v_from := v_week - 7 * v_weeks;
  return (
    with r as (
      select (x.issued_at at time zone 'Asia/Bangkok') - v_off as lt, x.net_before_vat
        from public.receipts x
       where x.store_id = s.id
         and x.issued_at >= ((v_from::timestamp + v_off) at time zone 'Asia/Bangkok')
         and x.issued_at < (((v_to + 1)::timestamp + v_off) at time zone 'Asia/Bangkok'))
    select jsonb_build_object('weeks', v_weeks, 'from', v_from, 'to', v_to, 'shift', v_shift,
      'days', coalesce((
        select jsonb_agg(jsonb_build_object('d', y.d, 'dow', extract(isodow from y.d)::integer, 'sales', y.sales, 'bills', y.bills) order by y.d)
          from (select r.lt::date as d, sum(r.net_before_vat)::bigint as sales, count(*)::integer as bills from r group by 1) y), '[]'::jsonb),
      'hours', coalesce((
        select jsonb_agg(jsonb_build_object('d', y.d, 'h', y.h, 'sales', y.sales, 'bills', y.bills) order by y.d, y.h)
          from (select r.lt::date as d, extract(hour from r.lt)::integer + v_shift as h,
                       sum(r.net_before_vat)::bigint as sales, count(*)::integer as bills
                  from r group by 1, 2) y), '[]'::jsonb)));
end $$;
revoke all on function public.labour_history(jsonb) from public, anon;
grant execute on function public.labour_history(jsonb) to authenticated, service_role;
