-- Bestie POS · migration 106 · Restaurant ops ROUND 6 (owner order 4 Dec 2026; plan docs/RESTAURANT-OPS-PLAN.md items 22, 13, 15).
--
--  1. DELIVERY MONEY per bill: besides the commission (migration 77) a platform deducts the promotion the SHOP funds and other fees;
--     they live in `delivery_bill_money` (one row per bill, written only through functions) together with a CAMPAIGN tag and the
--     HANDOVER stamp (time, the rider's name / code as typed, who handed the bag over). The delivery report now shows promotions,
--     fees, the net after all of them, how many bills were handed over and the average pickup wait (food ready → rider took it).
--     A PLATFORM STATEMENT (the CSV the platform sends with its payout) is imported as data (`delivery_statements` + lines,
--     append-only) and reconciled ON READ against the platform's bills: matched / differences / unknown order numbers / bills the
--     statement leaves out. "Apply the statement's promo and fees to the bill" and "record this payout" (one payout per statement,
--     through the existing `delivery_payouts`) close the loop. Campaign results add up sales and shop-paid promotion per tag.
--  2. FRIDGE LOG (module `fridge.log`, plan basic, off by default): fridges / freezers with an allowed range in TENTHS of a degree
--     and how many readings a day are expected; manual readings (an out-of-range reading needs the corrective action written down)
--     and sensor readings through `/api/fridge/reading` with a per-fridge key (shown once, only its SHA-256 stored). An out-of-range
--     manual reading alerts the managers at once; a sensor alerts on the SECOND out-of-range reading in a row (a door opened for a
--     minute is not an alarm). Not acknowledged within 30 minutes → the owners are told (the notification tick). Missed readings of
--     yesterday are reported at 06:00. Readings are append-only; only the acknowledgement / escalation stamps are ever set later.
--  3. HOLDING-COMPANY PORTAL FEED (part of the integration hub): a daily summary per shop (sales before VAT, gross, bills, covers,
--     average bill, payment mix, food cost and net from the daily P&L) is kept as VERSIONS: the summary of a closed day is recomputed
--     every hour for the last N days and a new version is written only when the figures changed (hash compare). Each new version is
--     PUSHED (HMAC-SHA256 signed POST to the https address the owner sets, 5 tries), can be PULLED (`GET /api/v1/daily?date=` with an
--     API key that has the new scope `daily`) or downloaded as a file. Owner-only settings, audited.
-- Money is integer satang; temperatures are integer tenths of °C.

-- ══ 0 · module fridge.log ════════════════════════════════════════════════════════════════════════════
do $$
declare r record; src text; dst text;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'stores_check_modules' loop
    src := pg_get_functiondef(r.oid);
    dst := regexp_replace(src, $a$'tours\.online'$a$, $a$'tours.online','fridge.log'$a$);
    if dst = src then raise exception 'migration 106: stores_check_modules not changed'; end if;
    execute dst;
  end loop;
end $$;

-- registry:fridge.log profiles= plan=basic,pro,resort depends=
create or replace function public.fridge_enabled(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not public.module_killed('fridge.log') and exists (
    select 1 from public.stores s where s.id = p_store and s.deleted_at is null
       and coalesce((s.module_overrides ->> 'fridge.log')::boolean, false))
$$;
revoke all on function public.fridge_enabled(uuid) from public, anon;
grant execute on function public.fridge_enabled(uuid) to authenticated, service_role;
insert into public.platform_flag_enforced (module_id) values ('fridge.log') on conflict do nothing;

-- the owners of a business (for escalations)
create or replace function public.org_owner_users(p_org uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select distinct s.user_id from public.staff s join public.roles r on r.id = s.role_id
   where s.org_id = p_org and s.active and r.built_in = 'owner' and s.user_id is not null
$$;
revoke all on function public.org_owner_users(uuid) from public, anon, authenticated;
grant execute on function public.org_owner_users(uuid) to service_role;

-- ══ 1 · DELIVERY MONEY ═══════════════════════════════════════════════════════════════════════════════
create table public.delivery_bill_money (
  order_id       uuid primary key references public.orders (id) on delete cascade,
  org_id         uuid not null references public.orgs (id) on delete cascade,
  store_id       uuid not null references public.stores (id) on delete cascade,
  promo          bigint not null default 0 check (promo between 0 and 1000000000),
  fees           bigint not null default 0 check (fees between 0 and 1000000000),
  campaign       text check (campaign is null or length(campaign) between 1 and 40),
  handed_over_at timestamptz,
  rider          text check (rider is null or length(rider) between 1 and 60),
  handed_by      uuid references public.staff (id) on delete set null,
  updated_at     timestamptz not null default now()
);
create index delivery_bill_money_store_idx on public.delivery_bill_money (store_id);
alter table public.delivery_bill_money enable row level security;
create policy delivery_bill_money_read on public.delivery_bill_money for select to authenticated using (public.can_access_store(org_id, store_id));
revoke all on public.delivery_bill_money from anon, authenticated;
grant select on public.delivery_bill_money to authenticated;
create trigger delivery_bill_money_live after insert or update on public.delivery_bill_money for each row execute function public.live_ping_row('store:{store_id}');

create or replace function public.delivery_money_rights(p_org uuid, p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_access_store(p_org, p_store)
     and (public.is_org_owner(p_org) or (public.has_permission(p_org, 'payment.take') and public.has_permission(p_org, 'report.view')))
$$;
revoke all on function public.delivery_money_rights(uuid, uuid) from public, anon;
grant execute on function public.delivery_money_rights(uuid, uuid) to authenticated, service_role;

-- p = { order_id, promo?, fees?, campaign? }   (an open bill: order.create; any bill: payment.take + report.view or the owner)
create or replace function public.set_delivery_money(p jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype; v_open boolean; v_promo bigint; v_fees bigint; v_camp text := nullif(btrim(coalesce(p ->> 'campaign', '')), '');
begin
  select * into o from public.orders where id = (p ->> 'order_id')::uuid;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  v_open := o.status not in ('paid', 'void');
  if not (public.delivery_money_rights(o.org_id, o.store_id)
          or (v_open and public.can_access_store(o.org_id, o.store_id) and public.has_permission(o.org_id, 'order.create'))) then
    raise exception 'delivery money needs payment.take and report.view' using errcode = '42501';
  end if;
  if not public.delivery_enabled(o.store_id) then raise exception 'the delivery module is off in this shop' using errcode = '0A000'; end if;
  if o.channel <> 'delivery' or o.delivery_platform_id is null or o.status = 'void' then raise exception 'this is not a delivery bill of a platform' using errcode = '55000'; end if;
  begin
    v_promo := coalesce((p ->> 'promo')::bigint, 0);
    v_fees := coalesce((p ->> 'fees')::bigint, 0);
  exception when others then raise exception 'amounts are whole satang' using errcode = '22023';
  end;
  if v_promo not between 0 and 1000000000 or v_fees not between 0 and 1000000000 or length(coalesce(v_camp, '')) > 40 then
    raise exception 'the amounts or the campaign are not valid' using errcode = '22023';
  end if;
  insert into public.delivery_bill_money (order_id, org_id, store_id, promo, fees, campaign)
  values (o.id, o.org_id, o.store_id, v_promo, v_fees, v_camp)
  on conflict (order_id) do update set promo = excluded.promo, fees = excluded.fees, campaign = excluded.campaign, updated_at = now();
  perform public.audit_record(o.org_id, o.store_id, 'settings.change', 'delivery_bill_money', o.id::text,
    jsonb_build_object('promo', v_promo, 'fees', v_fees, 'campaign', v_camp), 'db');
end $$;

-- p = { order_id, rider? }   (order.create) — the bag went to the rider; stamped once (a second press answers with the first stamp)
create or replace function public.stamp_delivery_handover(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare o public.orders%rowtype; m public.delivery_bill_money%rowtype; v_staff uuid; v_rider text := left(nullif(btrim(coalesce(p ->> 'rider', '')), ''), 60);
begin
  select * into o from public.orders where id = (p ->> 'order_id')::uuid;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if not (public.can_access_store(o.org_id, o.store_id) and public.has_permission(o.org_id, 'order.create')) then
    raise exception 'the handover needs order.create in this shop' using errcode = '42501';
  end if;
  if not public.delivery_enabled(o.store_id) then raise exception 'the delivery module is off in this shop' using errcode = '0A000'; end if;
  if o.channel <> 'delivery' or o.delivery_platform_id is null or o.status = 'void' then raise exception 'this is not a delivery bill of a platform' using errcode = '55000'; end if;
  select * into m from public.delivery_bill_money where order_id = o.id for update;
  if found and m.handed_over_at is not null then
    return jsonb_build_object('handed_over_at', m.handed_over_at, 'rider', m.rider, 'replay', true);
  end if;
  select f.id into v_staff from public.staff f where f.org_id = o.org_id and f.user_id = auth.uid() and f.active limit 1;
  insert into public.delivery_bill_money (order_id, org_id, store_id, handed_over_at, rider, handed_by)
  values (o.id, o.org_id, o.store_id, now(), v_rider, v_staff)
  on conflict (order_id) do update set handed_over_at = now(), rider = v_rider, handed_by = v_staff, updated_at = now()
  returning * into m;
  return jsonb_build_object('handed_over_at', m.handed_over_at, 'rider', m.rider, 'replay', false);
end $$;
revoke all on function public.set_delivery_money(jsonb), public.stamp_delivery_handover(jsonb) from public, anon;
grant execute on function public.set_delivery_money(jsonb), public.stamp_delivery_handover(jsonb) to authenticated, service_role;

-- the net a platform owes for one bill: what the guest paid minus commission, shop-funded promotion and fees
create or replace function public.delivery_bill_net(p_order uuid) returns bigint
language sql stable security definer set search_path = '' as $$
  select coalesce(r.payable, 0) - coalesce(o.commission_amount, 0) - coalesce(m.promo, 0) - coalesce(m.fees, 0)
    from public.orders o left join public.receipts r on r.order_id = o.id left join public.delivery_bill_money m on m.order_id = o.id
   where o.id = p_order
$$;
revoke all on function public.delivery_bill_net(uuid) from public, anon;
grant execute on function public.delivery_bill_net(uuid) to authenticated, service_role;

-- the report (replaces migration 77's): adds promo, fees, handed-over bills and the average pickup wait; `net` / `owed` now take
-- promotions and fees off too (both are 0 for every bill until someone records them, so old figures do not move)
create or replace function public.delivery_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and public.has_permission(s.org_id, 'report.view')) then
    raise exception 'the delivery report needs report.view' using errcode = '42501';
  end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 366 then raise exception 'the period is not valid' using errcode = '22023'; end if;
  return coalesce((
    with b as (
      select o.id, o.delivery_platform_id as pid, o.business_date, r.payable, coalesce(o.commission_amount, 0) as comm,
             coalesce(m.promo, 0) as promo, coalesce(m.fees, 0) as fees, m.handed_over_at,
             coalesce((select max(l.ready_at) from public.order_lines l where l.order_id = o.id and l.status <> 'void'), o.created_at) as ready
        from public.orders o join public.receipts r on r.order_id = o.id left join public.delivery_bill_money m on m.order_id = o.id
       where o.store_id = s.id and o.status = 'paid' and o.delivery_platform_id is not null)
    select jsonb_agg(jsonb_build_object(
      'platform_id', d.id, 'name', d.name, 'code', d.code, 'commission_bps', d.commission_bps,
      'bills',      (select count(*) from b where b.pid = d.id and b.business_date between v_from and v_to),
      'gross',      (select coalesce(sum(b.payable), 0) from b where b.pid = d.id and b.business_date between v_from and v_to),
      'commission', (select coalesce(sum(b.comm), 0) from b where b.pid = d.id and b.business_date between v_from and v_to),
      'promo',      (select coalesce(sum(b.promo), 0) from b where b.pid = d.id and b.business_date between v_from and v_to),
      'fees',       (select coalesce(sum(b.fees), 0) from b where b.pid = d.id and b.business_date between v_from and v_to),
      'net',        (select coalesce(sum(b.payable - b.comm - b.promo - b.fees), 0) from b where b.pid = d.id and b.business_date between v_from and v_to),
      'handed',     (select count(*) from b where b.pid = d.id and b.business_date between v_from and v_to and b.handed_over_at is not null),
      'wait_min',   (select round(avg(extract(epoch from (b.handed_over_at - b.ready)) / 60.0))::integer from b
                      where b.pid = d.id and b.business_date between v_from and v_to and b.handed_over_at is not null and b.handed_over_at >= b.ready),
      'paid_out',   (select coalesce(sum(x.amount), 0) from public.delivery_payouts x where x.platform_id = d.id),
      'owed',       (select coalesce(sum(b.payable - b.comm - b.promo - b.fees), 0) from b where b.pid = d.id)
                    - (select coalesce(sum(x.amount), 0) from public.delivery_payouts x where x.platform_id = d.id)
    ) order by d.name) from public.delivery_platforms d where d.store_id = s.id), '[]'::jsonb);
end $$;

-- p = { store_id, from, to } → [{ platform_id, name, campaign, bills, gross, promo, net }]   (report.view)
create or replace function public.delivery_campaign_report(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.can_access_store(s.org_id, s.id) and public.has_permission(s.org_id, 'report.view')) then
    raise exception 'the delivery report needs report.view' using errcode = '42501';
  end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 366 then raise exception 'the period is not valid' using errcode = '22023'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('platform_id', x.pid, 'name', x.name, 'campaign', x.campaign, 'bills', x.bills,
                                        'gross', x.gross, 'promo', x.promo, 'net', x.net) order by x.name, x.campaign)
      from (select d.id as pid, d.name, m.campaign, count(*) as bills, sum(r.payable) as gross, sum(m.promo) as promo,
                   sum(r.payable - coalesce(o.commission_amount, 0) - m.promo - m.fees) as net
              from public.orders o join public.receipts r on r.order_id = o.id join public.delivery_bill_money m on m.order_id = o.id
              join public.delivery_platforms d on d.id = o.delivery_platform_id
             where o.store_id = s.id and o.status = 'paid' and m.campaign is not null and o.business_date between v_from and v_to
             group by d.id, d.name, m.campaign) x), '[]'::jsonb);
end $$;
revoke all on function public.delivery_campaign_report(jsonb) from public, anon;
grant execute on function public.delivery_campaign_report(jsonb) to authenticated, service_role;

-- ── platform statements ──
create table public.delivery_statements (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  platform_id uuid not null references public.delivery_platforms (id),
  reference   text not null check (length(btrim(reference)) between 1 and 100),
  period_from date,
  period_to   date,
  payout_id   uuid references public.delivery_payouts (id),
  created_by  uuid references public.staff (id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (platform_id, reference),
  check (period_from is null or period_to is null or period_to >= period_from)
);
create table public.delivery_statement_lines (
  id           uuid primary key default gen_random_uuid(),
  statement_id uuid not null references public.delivery_statements (id) on delete cascade,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  ref          text not null check (length(ref) between 1 and 60),
  gross        bigint not null check (gross between -1000000000 and 1000000000),
  commission   bigint not null default 0 check (commission between -1000000000 and 1000000000),
  promo        bigint not null default 0 check (promo between -1000000000 and 1000000000),
  fees         bigint not null default 0 check (fees between -1000000000 and 1000000000),
  net          bigint not null check (net between -1000000000 and 1000000000),
  unique (statement_id, ref)
);
create index delivery_statements_platform_idx on public.delivery_statements (platform_id, created_at desc);
alter table public.delivery_statements enable row level security;
alter table public.delivery_statement_lines enable row level security;
create policy delivery_statements_read on public.delivery_statements for select to authenticated
  using (public.can_access_store(org_id, store_id) and public.has_permission(org_id, 'report.view'));
create policy delivery_statement_lines_read on public.delivery_statement_lines for select to authenticated
  using (public.can_access_store(org_id, store_id) and public.has_permission(org_id, 'report.view'));
revoke all on public.delivery_statements, public.delivery_statement_lines from anon, authenticated;
grant select on public.delivery_statements, public.delivery_statement_lines to authenticated;

-- a statement is history: its lines never change; the statement itself only gets its payout once
create or replace function public.delivery_statement_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'delivery_statement_lines' then
    if tg_op = 'UPDATE' then raise exception 'statement lines are history' using errcode = '23514'; end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if old.payout_id is not null or new.payout_id is null
       or (to_jsonb(new) - 'payout_id') <> (to_jsonb(old) - 'payout_id') then
      raise exception 'a statement is history (only its payout is set, once)' using errcode = '23514';
    end if;
    return new;
  end if;
  return old;
end $$;
create trigger delivery_statements_guard before update on public.delivery_statements for each row execute function public.delivery_statement_guard();
create trigger delivery_statement_lines_guard before update on public.delivery_statement_lines for each row execute function public.delivery_statement_guard();

-- p = { platform_id, reference, period_from?, period_to?, lines: [{ ref, gross, commission?, promo?, fees?, net }] }  (payment.take + report.view)
create or replace function public.import_delivery_statement(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare d public.delivery_platforms%rowtype; v_id uuid; v_staff uuid; e jsonb; n integer := 0;
begin
  select * into d from public.delivery_platforms where id = (p ->> 'platform_id')::uuid;
  if not found or not public.delivery_money_rights(d.org_id, d.store_id) then
    raise exception 'a platform statement needs payment.take and report.view' using errcode = '42501';
  end if;
  if not public.delivery_enabled(d.store_id) then raise exception 'the delivery module is off in this shop' using errcode = '0A000'; end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') not between 1 and 3000 then
    raise exception 'a statement has 1 to 3000 lines' using errcode = '22023';
  end if;
  select f.id into v_staff from public.staff f where f.org_id = d.org_id and f.user_id = auth.uid() and f.active limit 1;
  insert into public.delivery_statements (org_id, store_id, platform_id, reference, period_from, period_to, created_by)
  values (d.org_id, d.store_id, d.id, btrim(p ->> 'reference'), nullif(p ->> 'period_from', '')::date, nullif(p ->> 'period_to', '')::date, v_staff)
  returning id into v_id;
  for e in select * from jsonb_array_elements(p -> 'lines') loop
    begin
      insert into public.delivery_statement_lines (statement_id, org_id, store_id, ref, gross, commission, promo, fees, net)
      values (v_id, d.org_id, d.store_id, btrim(e ->> 'ref'), (e ->> 'gross')::bigint, coalesce((e ->> 'commission')::bigint, 0),
              coalesce((e ->> 'promo')::bigint, 0), coalesce((e ->> 'fees')::bigint, 0), (e ->> 'net')::bigint);
    exception
      when unique_violation then raise exception 'the same order number twice in one statement' using errcode = '22023';
      when others then raise exception 'a statement line is not valid' using errcode = '22023';
    end;
    n := n + 1;
  end loop;
  perform public.audit_record(d.org_id, d.store_id, 'settings.change', 'delivery_statements', v_id::text, jsonb_build_object('platform', d.code, 'lines', n), 'db');
  return v_id;
end $$;

-- the reconciliation, computed on read: every line against the platform's paid bill of that number, plus the bills of the period
-- the statement leaves out. A line is `matched` when gross AND net agree to the satang, `diff` when the bill exists but a figure
-- differs, `unknown` when no paid bill of that platform carries the number.
create or replace function public.delivery_statement_view(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare st public.delivery_statements%rowtype; v_lines jsonb; v_missing jsonb;
begin
  select * into st from public.delivery_statements where id = p_id;
  if not found or not (public.can_access_store(st.org_id, st.store_id) and public.has_permission(st.org_id, 'report.view')) then
    raise exception 'the statement needs report.view' using errcode = '42501';
  end if;
  with x as (
    select l.*, o.id as order_id, o.number, r.payable as b_gross, coalesce(o.commission_amount, 0) as b_comm,
           coalesce(m.promo, 0) as b_promo, coalesce(m.fees, 0) as b_fees
      from public.delivery_statement_lines l
      left join public.orders o on o.delivery_platform_id = st.platform_id and o.external_ref = l.ref and o.status = 'paid'
      left join public.receipts r on r.order_id = o.id
      left join public.delivery_bill_money m on m.order_id = o.id
     where l.statement_id = st.id)
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id, 'ref', x.ref, 'gross', x.gross, 'commission', x.commission, 'promo', x.promo, 'fees', x.fees, 'net', x.net,
      'order_id', x.order_id, 'number', x.number,
      'status', case when x.order_id is null then 'unknown'
                     when x.gross = x.b_gross and x.net = x.b_gross - x.b_comm - x.b_promo - x.b_fees then 'matched' else 'diff' end,
      'bill', case when x.order_id is null then null else jsonb_build_object('gross', x.b_gross, 'commission', x.b_comm, 'promo', x.b_promo,
                     'fees', x.b_fees, 'net', x.b_gross - x.b_comm - x.b_promo - x.b_fees) end) order by x.ref), '[]'::jsonb)
    into v_lines from x;
  select coalesce(jsonb_agg(jsonb_build_object('order_id', o.id, 'number', o.number, 'ref', o.external_ref, 'date', o.business_date,
                                                'net', public.delivery_bill_net(o.id)) order by o.business_date, o.number), '[]'::jsonb)
    into v_missing
    from public.orders o
   where o.delivery_platform_id = st.platform_id and o.status = 'paid'
     and st.period_from is not null and st.period_to is not null and o.business_date between st.period_from and st.period_to
     and (o.external_ref is null or not exists (select 1 from public.delivery_statement_lines l where l.statement_id = st.id and l.ref = o.external_ref));
  return jsonb_build_object(
    'statement', jsonb_build_object('id', st.id, 'platform_id', st.platform_id, 'reference', st.reference, 'period_from', st.period_from,
                                    'period_to', st.period_to, 'payout_id', st.payout_id, 'created_at', st.created_at,
                                    'total_net', (select coalesce(sum(net), 0) from public.delivery_statement_lines where statement_id = st.id)),
    'lines', v_lines, 'missing', v_missing);
end $$;

-- the shop agrees with the statement's promo and fees for this bill (the commission stays as agreed with the platform)
create or replace function public.apply_statement_line(p_line uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare l public.delivery_statement_lines%rowtype; st public.delivery_statements%rowtype; o public.orders%rowtype;
begin
  select * into l from public.delivery_statement_lines where id = p_line;
  if not found then raise exception 'unknown statement line' using errcode = 'P0002'; end if;
  select * into st from public.delivery_statements where id = l.statement_id;
  if not public.delivery_money_rights(st.org_id, st.store_id) then raise exception 'a platform statement needs payment.take and report.view' using errcode = '42501'; end if;
  select * into o from public.orders where delivery_platform_id = st.platform_id and external_ref = l.ref and status = 'paid';
  if not found then raise exception 'no paid bill of this platform has that number' using errcode = '55000'; end if;
  if l.promo < 0 or l.fees < 0 then raise exception 'the statement line has a negative promotion or fee' using errcode = '22023'; end if;
  insert into public.delivery_bill_money (order_id, org_id, store_id, promo, fees)
  values (o.id, o.org_id, o.store_id, l.promo, l.fees)
  on conflict (order_id) do update set promo = excluded.promo, fees = excluded.fees, updated_at = now();
  perform public.audit_record(o.org_id, o.store_id, 'settings.change', 'delivery_bill_money', o.id::text,
    jsonb_build_object('from_statement', st.id, 'promo', l.promo, 'fees', l.fees), 'db');
end $$;

-- the money of a statement arrived: one payout (the statement's total net), recorded once
create or replace function public.record_statement_payout(p_id uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare st public.delivery_statements%rowtype; v_total bigint; v_pay uuid; v_staff uuid;
begin
  select * into st from public.delivery_statements where id = p_id for update;
  if not found or not public.delivery_money_rights(st.org_id, st.store_id) then
    raise exception 'recording a platform payout needs payment.take and report.view' using errcode = '42501';
  end if;
  if st.payout_id is not null then return st.payout_id; end if;
  select coalesce(sum(net), 0) into v_total from public.delivery_statement_lines where statement_id = st.id;
  if v_total < 1 then raise exception 'the statement pays nothing' using errcode = '22023'; end if;
  select f.id into v_staff from public.staff f where f.org_id = st.org_id and f.user_id = auth.uid() and f.active limit 1;
  insert into public.delivery_payouts (org_id, store_id, platform_id, amount, period_from, period_to, reference, created_by)
  values (st.org_id, st.store_id, st.platform_id, v_total, st.period_from, st.period_to, left('statement: ' || st.reference, 100), v_staff)
  returning id into v_pay;
  update public.delivery_statements set payout_id = v_pay where id = st.id;
  perform public.audit_record(st.org_id, st.store_id, 'payment.tender', 'delivery_payouts', v_pay::text, jsonb_build_object('statement', st.id, 'amount', v_total), 'db');
  return v_pay;
end $$;

-- a statement imported by mistake can be removed while no payout was recorded from it
create or replace function public.delete_delivery_statement(p_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare st public.delivery_statements%rowtype;
begin
  select * into st from public.delivery_statements where id = p_id;
  if not found or not public.delivery_money_rights(st.org_id, st.store_id) then
    raise exception 'a platform statement needs payment.take and report.view' using errcode = '42501';
  end if;
  if st.payout_id is not null then raise exception 'a payout was recorded from this statement' using errcode = '55000'; end if;
  delete from public.delivery_statements where id = st.id;
  perform public.audit_record(st.org_id, st.store_id, 'settings.change', 'delivery_statements', st.id::text, jsonb_build_object('deleted', true), 'db');
end $$;
revoke all on function public.import_delivery_statement(jsonb), public.delivery_statement_view(uuid), public.apply_statement_line(uuid),
  public.record_statement_payout(uuid), public.delete_delivery_statement(uuid) from public, anon;
grant execute on function public.import_delivery_statement(jsonb), public.delivery_statement_view(uuid), public.apply_statement_line(uuid),
  public.record_statement_payout(uuid), public.delete_delivery_statement(uuid) to authenticated, service_role;

-- ══ 2 · FRIDGE LOG ═══════════════════════════════════════════════════════════════════════════════════
create table public.fridges (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.orgs (id) on delete cascade,
  store_id   uuid not null references public.stores (id) on delete cascade,
  name       text not null check (length(btrim(name)) between 1 and 40),
  kind       text not null default 'fridge' check (kind in ('fridge', 'freezer', 'chiller', 'hot', 'other')),
  min_t      integer not null check (min_t between -500 and 1500),     -- tenths of °C
  max_t      integer not null check (max_t between -500 and 1500),
  per_day    integer not null default 2 check (per_day between 0 and 24),
  active     boolean not null default true,
  key_hash   text check (key_hash is null or key_hash ~ '^[0-9a-f]{64}$'),
  key_hint   text check (key_hint is null or length(key_hint) <= 8),
  created_at timestamptz not null default now(),
  unique (store_id, name),
  check (min_t < max_t)
);
create unique index fridges_key_uidx on public.fridges (key_hash) where key_hash is not null;
create table public.fridge_readings (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  fridge_id    uuid not null references public.fridges (id) on delete cascade,
  temp_t       integer not null check (temp_t between -600 and 2000),
  source       text not null check (source in ('manual', 'sensor')),
  out_of_range boolean not null,
  note         text check (note is null or length(note) <= 200),
  action       text check (action is null or length(action) <= 200),
  staff_id     uuid references public.staff (id) on delete set null,
  created_at   timestamptz not null default now(),
  alerted_at   timestamptz,
  ack_at       timestamptz,
  ack_by       uuid references public.staff (id) on delete set null,
  ack_note     text check (ack_note is null or length(ack_note) <= 200),
  escalated_at timestamptz
);
create index fridge_readings_fridge_idx on public.fridge_readings (fridge_id, created_at desc);
create index fridge_readings_open_idx on public.fridge_readings (fridge_id) where alerted_at is not null and ack_at is null;
alter table public.fridges enable row level security;
alter table public.fridge_readings enable row level security;
create policy fridges_read on public.fridges for select to authenticated using (public.can_access_store(org_id, store_id));
create policy fridge_readings_read on public.fridge_readings for select to authenticated using (public.can_access_store(org_id, store_id));
revoke all on public.fridges, public.fridge_readings from anon, authenticated;
grant select (id, org_id, store_id, name, kind, min_t, max_t, per_day, active, key_hint, created_at) on public.fridges to authenticated;
grant select on public.fridge_readings to authenticated;
create trigger fridges_live after insert or update on public.fridges for each row execute function public.live_ping_row('store:{store_id}');
create trigger fridge_readings_live after insert or update on public.fridge_readings for each row execute function public.live_ping_row('store:{store_id}');

-- a reading is history: only the alert / acknowledgement / escalation stamps are set later, once each
create or replace function public.fridge_readings_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'fridge readings are history' using errcode = '23514'; end if;
  if (to_jsonb(new) - 'alerted_at' - 'ack_at' - 'ack_by' - 'ack_note' - 'escalated_at')
     <> (to_jsonb(old) - 'alerted_at' - 'ack_at' - 'ack_by' - 'ack_note' - 'escalated_at')
     or (old.alerted_at is not null and new.alerted_at is distinct from old.alerted_at)
     or (old.ack_at is not null and (new.ack_at is distinct from old.ack_at or new.ack_note is distinct from old.ack_note))
     or (old.escalated_at is not null and new.escalated_at is distinct from old.escalated_at) then
    raise exception 'fridge readings are history' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger fridge_readings_guard_trg before update or delete on public.fridge_readings for each row execute function public.fridge_readings_guard();

-- who writes readings: the kitchen (kds.use), stock people, the front of house (order.create) and the owner
create or replace function public.fridge_can_log(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null and public.can_access_store(s.org_id, s.id)
                    and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'kds.use') or public.has_permission(s.org_id, 'stock.manage')
                         or public.has_permission(s.org_id, 'stock.view') or public.has_permission(s.org_id, 'order.create')))
$$;
-- who sets fridges up and acknowledges alerts: the owner, stock managers and report readers (managers)
create or replace function public.fridge_can_manage(p_store uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.stores s where s.id = p_store and s.deleted_at is null and public.can_access_store(s.org_id, s.id)
                    and (public.is_org_owner(s.org_id) or public.has_permission(s.org_id, 'stock.manage') or public.has_permission(s.org_id, 'report.view')))
$$;
revoke all on function public.fridge_can_log(uuid), public.fridge_can_manage(uuid) from public, anon;
grant execute on function public.fridge_can_log(uuid), public.fridge_can_manage(uuid) to authenticated, service_role;

create or replace function public.fmt_tenths(p integer) returns text
language sql immutable set search_path = '' as $$ select to_char(p / 10.0, 'FM9990.0') $$;

-- p = { store_id, id?, name, kind, min_t, max_t, per_day?, active? }
create or replace function public.save_fridge(p jsonb) returns uuid
language plpgsql security definer set search_path = '' as $$
declare s public.stores%rowtype; v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.fridge_can_manage(s.id) then raise exception 'fridges are set up by the owner or a manager' using errcode = '42501'; end if;
  if not public.fridge_enabled(s.id) then raise exception 'the fridge log is off in this shop' using errcode = '0A000'; end if;
  begin
    if v_id is null then
      insert into public.fridges (org_id, store_id, name, kind, min_t, max_t, per_day, active)
      values (s.org_id, s.id, btrim(p ->> 'name'), coalesce(p ->> 'kind', 'fridge'), (p ->> 'min_t')::integer, (p ->> 'max_t')::integer,
              coalesce((p ->> 'per_day')::integer, 2), coalesce((p ->> 'active')::boolean, true)) returning id into v_id;
    else
      update public.fridges set name = coalesce(btrim(p ->> 'name'), name), kind = coalesce(p ->> 'kind', kind),
             min_t = coalesce((p ->> 'min_t')::integer, min_t), max_t = coalesce((p ->> 'max_t')::integer, max_t),
             per_day = coalesce((p ->> 'per_day')::integer, per_day), active = coalesce((p ->> 'active')::boolean, active)
       where id = v_id and store_id = s.id;
      if not found then raise exception 'unknown fridge' using errcode = '22023'; end if;
    end if;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'the fridge settings are not valid' using errcode = '22023';
  end;
  perform public.audit_record(s.org_id, s.id, 'settings.change', 'fridges', v_id::text,
    jsonb_build_object('min_t', p -> 'min_t', 'max_t', p -> 'max_t', 'per_day', p -> 'per_day', 'active', p -> 'active'), 'db');
  return v_id;
end $$;

-- a new sensor key (shown ONCE; the old one stops working at once)
create or replace function public.rotate_fridge_key(p_fridge uuid) returns text
language plpgsql security definer set search_path = '' as $$
declare fr public.fridges%rowtype; v_key text;
begin
  select * into fr from public.fridges where id = p_fridge for update;
  if not found or not public.fridge_can_manage(fr.store_id) then raise exception 'fridges are set up by the owner or a manager' using errcode = '42501'; end if;
  if not public.fridge_enabled(fr.store_id) then raise exception 'the fridge log is off in this shop' using errcode = '0A000'; end if;
  v_key := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  update public.fridges set key_hash = encode(sha256(convert_to(v_key, 'utf8')), 'hex'), key_hint = right(v_key, 4) where id = fr.id;
  perform public.audit_record(fr.org_id, fr.store_id, 'settings.change', 'fridges', fr.id::text, jsonb_build_object('sensor_key', 'rotated'), 'db');
  return v_key;
end $$;

-- the managers hear about one out-of-range reading (app + LINE, urgent, once per reading)
create or replace function public.fridge_alert(p_reading uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare rd public.fridge_readings%rowtype; fr public.fridges%rowtype; v_t text;
begin
  select * into rd from public.fridge_readings where id = p_reading;
  select * into fr from public.fridges where id = rd.fridge_id;
  v_t := public.fmt_tenths(rd.temp_t) || ' °C (' || public.fmt_tenths(fr.min_t) || ' – ' || public.fmt_tenths(fr.max_t) || ')';
  perform public.notify_managers(fr.org_id, fr.store_id, jsonb_build_object('kind', 'fridge.alert', 'href', '/fridges', 'urgent', true,
    'dedupe', 'fridge:' || rd.id,
    'title', jsonb_build_object('th', 'อุณหภูมิตู้ ' || fr.name || ' ผิดช่วง', 'en', 'Fridge ' || fr.name || ' is out of range'),
    'body', jsonb_build_object('th', 'อ่านได้ ' || v_t || ' กรุณาตรวจและกดรับทราบ', 'en', 'Read ' || v_t || ' — please check it and acknowledge')));
exception when others then
  raise warning 'fridge_alert failed: %', sqlerrm;
end $$;
revoke all on function public.fridge_alert(uuid) from public, anon, authenticated;

-- the one insert path (manual and sensor); decides whether this reading alerts
create or replace function public.fridge_insert_reading(fr public.fridges, p_temp integer, p_source text, p_note text, p_action text, p_staff uuid, p_id uuid)
returns public.fridge_readings
language plpgsql security definer set search_path = '' as $$
declare rd public.fridge_readings%rowtype; v_out boolean := p_temp < fr.min_t or p_temp > fr.max_t; v_prev public.fridge_readings%rowtype; v_alert boolean := false;
begin
  if v_out then
    if p_source = 'manual' then
      v_alert := true;
    else
      -- a sensor alerts on the SECOND out-of-range reading in a row, and not again while an alert of this fridge is open
      select * into v_prev from public.fridge_readings r where r.fridge_id = fr.id and r.source = 'sensor' and r.created_at > now() - interval '60 minutes'
       order by r.created_at desc limit 1;
      v_alert := found and v_prev.out_of_range
                 and not exists (select 1 from public.fridge_readings r where r.fridge_id = fr.id and r.alerted_at is not null and r.ack_at is null
                                    and r.created_at > now() - interval '60 minutes');
    end if;
  end if;
  insert into public.fridge_readings (id, org_id, store_id, fridge_id, temp_t, source, out_of_range, note, action, staff_id, alerted_at)
  values (coalesce(p_id, gen_random_uuid()), fr.org_id, fr.store_id, fr.id, p_temp, p_source, v_out, p_note, p_action, p_staff,
          case when v_alert then now() end)
  returning * into rd;
  if v_alert then perform public.fridge_alert(rd.id); end if;
  return rd;
end $$;
revoke all on function public.fridge_insert_reading(public.fridges, integer, text, text, text, uuid, uuid) from public, anon, authenticated;

-- p = { fridge_id, temp_t, note?, action?, client_id? } → { id, out_of_range, alerted, replay }
create or replace function public.record_fridge_reading(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare fr public.fridges%rowtype; rd public.fridge_readings%rowtype; v_temp integer; v_staff uuid; v_id uuid := nullif(p ->> 'client_id', '')::uuid;
        v_note text := left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200); v_action text := left(nullif(btrim(coalesce(p ->> 'action', '')), ''), 200);
begin
  select * into fr from public.fridges where id = (p ->> 'fridge_id')::uuid;
  if not found or not public.fridge_can_log(fr.store_id) then raise exception 'logging a fridge needs a shop role' using errcode = '42501'; end if;
  if not public.fridge_enabled(fr.store_id) then raise exception 'the fridge log is off in this shop' using errcode = '0A000'; end if;
  if v_id is not null then
    select * into rd from public.fridge_readings where id = v_id and fridge_id = fr.id;
    if found then return jsonb_build_object('id', rd.id, 'out_of_range', rd.out_of_range, 'alerted', rd.alerted_at is not null, 'replay', true); end if;
  end if;
  begin
    v_temp := (p ->> 'temp_t')::integer;
  exception when others then raise exception 'the temperature is not a number' using errcode = '22023';
  end;
  if v_temp is null or v_temp not between -600 and 2000 then raise exception 'the temperature is not valid' using errcode = '22023'; end if;
  if (v_temp < fr.min_t or v_temp > fr.max_t) and length(coalesce(v_action, '')) < 3 then
    raise exception 'an out-of-range reading needs the corrective action' using errcode = '23514';
  end if;
  select f.id into v_staff from public.staff f where f.org_id = fr.org_id and f.user_id = auth.uid() and f.active limit 1;
  rd := public.fridge_insert_reading(fr, v_temp, 'manual', v_note, v_action, v_staff, v_id);
  return jsonb_build_object('id', rd.id, 'out_of_range', rd.out_of_range, 'alerted', rd.alerted_at is not null, 'replay', false);
end $$;

-- the sensor's door (service role only, behind /api/fridge/reading; the fridge's key is the only key)
-- → { ok: true, id, out_of_range, alerted } | { ok: true, skipped: true } | { ok: false, error: 'unauthorized' | 'off' | 'invalid' }
create or replace function public.fridge_sensor_reading(p_key text, p_temp_t integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare fr public.fridges%rowtype; rd public.fridge_readings%rowtype;
begin
  select * into fr from public.fridges where p_key ~ '^[0-9a-f]{64}$' and key_hash = encode(sha256(convert_to(p_key, 'utf8')), 'hex') and active;
  if not found then return jsonb_build_object('ok', false, 'error', 'unauthorized'); end if;
  if not public.fridge_enabled(fr.store_id) then return jsonb_build_object('ok', false, 'error', 'off'); end if;
  if p_temp_t is null or p_temp_t not between -600 and 2000 then return jsonb_build_object('ok', false, 'error', 'invalid'); end if;
  -- one reading a minute per fridge is plenty; extra posts are answered but not stored
  if exists (select 1 from public.fridge_readings r where r.fridge_id = fr.id and r.source = 'sensor' and r.created_at > now() - interval '55 seconds') then
    return jsonb_build_object('ok', true, 'skipped', true);
  end if;
  rd := public.fridge_insert_reading(fr, p_temp_t, 'sensor', null, null, null, null);
  return jsonb_build_object('ok', true, 'id', rd.id, 'out_of_range', rd.out_of_range, 'alerted', rd.alerted_at is not null);
end $$;
revoke all on function public.fridge_sensor_reading(text, integer) from public, anon, authenticated;
grant execute on function public.fridge_sensor_reading(text, integer) to service_role;

-- p = { reading_id, note? } — acknowledges every open alert of that fridge up to that reading → number acknowledged
create or replace function public.ack_fridge_alert(p jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare rd public.fridge_readings%rowtype; v_staff uuid; n integer;
begin
  select * into rd from public.fridge_readings where id = (p ->> 'reading_id')::uuid;
  if not found or not public.fridge_can_manage(rd.store_id) then raise exception 'acknowledging needs a manager' using errcode = '42501'; end if;
  select f.id into v_staff from public.staff f where f.org_id = rd.org_id and f.user_id = auth.uid() and f.active limit 1;
  update public.fridge_readings set ack_at = now(), ack_by = v_staff, ack_note = left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200)
   where fridge_id = rd.fridge_id and out_of_range and ack_at is null and created_at <= rd.created_at;
  get diagnostics n = row_count;
  return n;
end $$;

-- the tick: an alert nobody acknowledged within 30 minutes goes to the owners (once per fridge alert) → number of fridges escalated
create or replace function public.fridge_escalate() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; u uuid; n integer := 0; v_t text;
begin
  for r in select distinct on (rd.fridge_id) rd.*, fr.name, fr.min_t, fr.max_t
             from public.fridge_readings rd join public.fridges fr on fr.id = rd.fridge_id
            where rd.alerted_at is not null and rd.ack_at is null and rd.escalated_at is null and rd.alerted_at < now() - interval '30 minutes'
            order by rd.fridge_id, rd.created_at desc loop
    v_t := public.fmt_tenths(r.temp_t) || ' °C (' || public.fmt_tenths(r.min_t) || ' – ' || public.fmt_tenths(r.max_t) || ')';
    for u in select * from public.org_owner_users(r.org_id) loop
      perform public.notify_user(jsonb_build_object('user_id', u, 'org_id', r.org_id, 'kind', 'fridge.escalate', 'href', '/fridges', 'urgent', true,
        'dedupe', 'fridge-esc:' || r.id,
        'title', jsonb_build_object('th', 'ยังไม่มีใครรับทราบ: ตู้ ' || r.name || ' ผิดช่วง', 'en', 'Not acknowledged: fridge ' || r.name || ' out of range'),
        'body', jsonb_build_object('th', 'อ่านได้ ' || v_t || ' เกิน 30 นาทีแล้วยังไม่มีผู้จัดการรับทราบ', 'en', 'Read ' || v_t || ' — no manager acknowledged it within 30 minutes')));
    end loop;
    update public.fridge_readings set escalated_at = now()
     where fridge_id = r.fridge_id and alerted_at is not null and ack_at is null and escalated_at is null and alerted_at < now() - interval '30 minutes';
    n := n + 1;
  end loop;
  return n;
end $$;

-- 06:00: a fridge that got fewer readings than it should yesterday tells the managers (once per fridge per day) → fridges reported
create or replace function public.fridge_missed_check(p_day date default null) returns integer
language plpgsql security definer set search_path = '' as $$
declare v_day date := coalesce(p_day, (now() at time zone 'Asia/Bangkok')::date - 1); r record; n integer := 0;
begin
  for r in select fr.*, (select count(*) from public.fridge_readings rd where rd.fridge_id = fr.id
                            and (rd.created_at at time zone 'Asia/Bangkok')::date = v_day) as got
             from public.fridges fr where fr.active and fr.per_day > 0 and fr.created_at < (v_day::timestamp at time zone 'Asia/Bangkok')
              and public.fridge_enabled(fr.store_id) loop
    continue when r.got >= r.per_day;
    perform public.notify_managers(r.org_id, r.store_id, jsonb_build_object('kind', 'fridge.missed', 'href', '/fridges',
      'dedupe', 'fridge-missed:' || r.id || ':' || v_day,
      'title', jsonb_build_object('th', 'ตู้ ' || r.name || ' บันทึกอุณหภูมิไม่ครบ', 'en', 'Fridge ' || r.name || ': readings missed'),
      'body', jsonb_build_object('th', 'วันที่ ' || v_day || ' บันทึก ' || r.got || ' จาก ' || r.per_day || ' ครั้ง',
                                 'en', v_day || ': ' || r.got || ' of ' || r.per_day || ' readings')));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.fridge_escalate(), public.fridge_missed_check(date) from public, anon, authenticated;
grant execute on function public.fridge_escalate(), public.fridge_missed_check(date) to service_role;

-- p = { store_id, from, to (Bangkok dates, ≤ 62 days) } → { fridges: [...], readings: [... with the names of who wrote / acknowledged] }
create or replace function public.fridge_log(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date;
begin
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not (public.fridge_can_log(s.id) or public.fridge_can_manage(s.id)) then raise exception 'the fridge log needs a shop role' using errcode = '42501'; end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 61 then raise exception 'a period of up to 62 days' using errcode = '22023'; end if;
  return jsonb_build_object(
    'fridges', coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'kind', f.kind, 'min_t', f.min_t, 'max_t', f.max_t,
        'per_day', f.per_day, 'active', f.active, 'key_hint', f.key_hint,
        'last', (select jsonb_build_object('temp_t', r.temp_t, 'at', r.created_at, 'out_of_range', r.out_of_range) from public.fridge_readings r
                  where r.fridge_id = f.id order by r.created_at desc limit 1),
        'open_alert', (select r.id from public.fridge_readings r where r.fridge_id = f.id and r.alerted_at is not null and r.ack_at is null
                        order by r.created_at desc limit 1)) order by f.name)
      from public.fridges f where f.store_id = s.id), '[]'::jsonb),
    'readings', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'fridge_id', r.fridge_id, 'temp_t', r.temp_t, 'source', r.source,
        'out_of_range', r.out_of_range, 'note', r.note, 'action', r.action, 'at', r.created_at, 'by', st.display_name,
        'alerted', r.alerted_at is not null, 'ack_at', r.ack_at, 'ack_by', ak.display_name, 'ack_note', r.ack_note,
        'escalated', r.escalated_at is not null) order by r.created_at desc)
      from public.fridge_readings r left join public.staff st on st.id = r.staff_id left join public.staff ak on ak.id = r.ack_by
     where r.store_id = s.id and (r.created_at at time zone 'Asia/Bangkok')::date between v_from and v_to), '[]'::jsonb));
end $$;
revoke all on function public.save_fridge(jsonb), public.rotate_fridge_key(uuid), public.record_fridge_reading(jsonb), public.ack_fridge_alert(jsonb),
  public.fridge_log(jsonb) from public, anon;
grant execute on function public.save_fridge(jsonb), public.rotate_fridge_key(uuid), public.record_fridge_reading(jsonb), public.ack_fridge_alert(jsonb),
  public.fridge_log(jsonb) to authenticated, service_role;

-- ══ 3 · HOLDING-COMPANY PORTAL FEED ═════════════════════════════════════════════════════════════════
alter table public.api_keys drop constraint if exists api_keys_scopes_check;
alter table public.api_keys add constraint api_keys_scopes_check check (scopes <@ array['sales', 'menu', 'daily']);

create table public.portal_feeds (
  org_id     uuid primary key references public.orgs (id) on delete cascade,
  url        text check (url is null or url ~ '^https://[^\s]{4,255}$'),
  secret     text not null,
  active     boolean not null default true,
  days_back  integer not null default 7 check (days_back between 1 and 31),
  fail_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.portal_versions (
  org_id     uuid not null references public.orgs (id) on delete cascade,
  store_id   uuid not null references public.stores (id) on delete cascade,
  day        date not null,
  version    integer not null check (version >= 1),
  hash       text not null,
  payload    jsonb not null,
  created_at timestamptz not null default now(),
  primary key (store_id, day, version)
);
create table public.portal_runs (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.orgs (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  day         date not null,
  version     integer not null,
  status      text not null default 'queued' check (status in ('queued', 'sent', 'failed')),
  tries       integer not null default 0,
  next_try_at timestamptz not null default now(),
  last_status integer,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz,
  unique (store_id, day, version)
);
create index portal_runs_due_idx on public.portal_runs (next_try_at) where status = 'queued';
alter table public.portal_feeds enable row level security;
alter table public.portal_versions enable row level security;
alter table public.portal_runs enable row level security;
create policy portal_runs_read on public.portal_runs for select to authenticated using (public.is_org_owner(org_id));
create policy portal_versions_read on public.portal_versions for select to authenticated using (public.is_org_owner(org_id));
revoke all on public.portal_feeds, public.portal_versions, public.portal_runs from anon, authenticated;
grant select on public.portal_runs, public.portal_versions to authenticated;
-- the feed row holds the signing secret: read through portal_feed_get only

-- the figures of one shop for one Bangkok day (receipts by the day they were ISSUED; food cost / net from the daily P&L)
create or replace function public.portal_day_summary(p_store uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare s public.stores%rowtype; v_from timestamptz := (p_day::timestamp) at time zone 'Asia/Bangkok'; v_to timestamptz := ((p_day + 1)::timestamp) at time zone 'Asia/Bangkok';
        v_sales bigint; v_gross bigint; v_bills integer; v_covers bigint; v_pay jsonb; v_pnl jsonb;
begin
  select * into s from public.stores where id = p_store;
  select coalesce(sum(r.net_before_vat), 0), coalesce(sum(r.payable), 0), count(*), coalesce(sum(coalesce(o.covers, 0)), 0)
    into v_sales, v_gross, v_bills, v_covers
    from public.receipts r join public.orders o on o.id = r.order_id where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to;
  select coalesce(jsonb_object_agg(x.tender, x.amount), '{}'::jsonb) into v_pay
    from (select py.tender, sum(py.amount) as amount from public.payments py join public.receipts r on r.order_id = py.order_id
           where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to and py.status = 'confirmed' group by py.tender) x;
  begin
    v_pnl := public.pnl_day_core(p_store, p_day);
  exception when others then
    v_pnl := null;   -- the P&L is optional: the summary goes out without food cost / net
  end;
  return jsonb_build_object('store_id', s.id, 'store', s.name, 'date', p_day, 'currency', 'THB', 'unit', 'satang',
    'sales_before_vat', v_sales, 'gross', v_gross, 'bills', v_bills, 'covers', v_covers,
    'avg_bill', case when v_bills > 0 then round(v_gross::numeric / v_bills)::bigint else 0 end,
    'payments', v_pay, 'food_cost', (v_pnl ->> 'food_cost')::bigint, 'net', (v_pnl ->> 'net')::bigint);
end $$;
revoke all on function public.portal_day_summary(uuid, date) from public, anon, authenticated;
grant execute on function public.portal_day_summary(uuid, date) to service_role;

-- keep a version when the figures changed → { version, changed, payload }
create or replace function public.portal_snapshot(p_store uuid, p_day date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_payload jsonb := public.portal_day_summary(p_store, p_day); v_hash text; v_last public.portal_versions%rowtype; v_org uuid;
begin
  v_hash := encode(sha256(convert_to(v_payload::text, 'utf8')), 'hex');
  select * into v_last from public.portal_versions where store_id = p_store and day = p_day order by version desc limit 1;
  if found and v_last.hash = v_hash then
    return jsonb_build_object('version', v_last.version, 'changed', false, 'payload', v_last.payload);
  end if;
  select org_id into v_org from public.stores where id = p_store;
  insert into public.portal_versions (org_id, store_id, day, version, hash, payload)
  values (v_org, p_store, p_day, coalesce(v_last.version, 0) + 1, v_hash, v_payload)
  on conflict do nothing;
  return jsonb_build_object('version', coalesce(v_last.version, 0) + 1, 'changed', true, 'payload', v_payload);
end $$;
revoke all on function public.portal_snapshot(uuid, date) from public, anon, authenticated;
grant execute on function public.portal_snapshot(uuid, date) to service_role;

-- the tick (hourly): every CLOSED day of the last N days of every shop of a business whose feed is on; a new version is queued for the push
create or replace function public.portal_feed_tick() returns integer
language plpgsql security definer set search_path = '' as $$
declare fd public.portal_feeds%rowtype; s record; d date; v_today date := (now() at time zone 'Asia/Bangkok')::date; snap jsonb; n integer := 0;
begin
  for fd in select * from public.portal_feeds where active loop
    continue when not public.hub_enabled(fd.org_id);
    for s in select st.id from public.stores st where st.org_id = fd.org_id and st.deleted_at is null loop
      for d in select generate_series(v_today - fd.days_back, v_today - 1, interval '1 day')::date loop
        snap := public.portal_snapshot(s.id, d);
        if (snap ->> 'changed')::boolean and fd.url is not null then
          insert into public.portal_runs (org_id, store_id, day, version) values (fd.org_id, s.id, d, (snap ->> 'version')::integer)
          on conflict do nothing;
          n := n + 1;
        end if;
      end loop;
    end loop;
  end loop;
  return n;
end $$;

-- due pushes (5 tries: 1 min, 5 min, 30 min, 2 h); a feed failing 20 pushes in a row is switched off
create or replace function public.portal_claim(p_limit integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  with due as (
    select x.id from public.portal_runs x join public.portal_feeds f on f.org_id = x.org_id and f.active and f.url is not null
     where x.status = 'queued' and x.next_try_at <= now() order by x.next_try_at limit least(greatest(coalesce(p_limit, 20), 1), 50) for update of x skip locked),
  upd as (
    update public.portal_runs x set tries = tries + 1, next_try_at = now() + case tries when 0 then interval '1 minute' when 1 then interval '5 minutes' when 2 then interval '30 minutes' else interval '2 hours' end
      from due where x.id = due.id returning x.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'url', f.url, 'secret', f.secret,
           'payload', jsonb_build_object('event', 'daily.summary', 'id', u.id, 'store_id', u.store_id, 'date', u.day, 'version', u.version, 'data', v.payload))), '[]'::jsonb)
    into r
    from upd u join public.portal_feeds f on f.org_id = u.org_id
    join public.portal_versions v on v.store_id = u.store_id and v.day = u.day and v.version = u.version;
  return r;
end $$;
create or replace function public.portal_report(p_id uuid, p_ok boolean, p_status integer) returns void
language plpgsql security definer set search_path = '' as $$
declare x public.portal_runs%rowtype;
begin
  select * into x from public.portal_runs where id = p_id;
  if not found then return; end if;
  if p_ok then
    update public.portal_runs set status = 'sent', sent_at = now(), last_status = p_status where id = x.id;
    update public.portal_feeds set fail_count = 0 where org_id = x.org_id;
  else
    update public.portal_runs set last_status = p_status, status = case when x.tries >= 5 then 'failed' else 'queued' end where id = x.id;
    if x.tries >= 5 then
      update public.portal_feeds set fail_count = fail_count + 1, active = (fail_count + 1) < 20 where org_id = x.org_id;
    end if;
  end if;
end $$;
revoke all on function public.portal_feed_tick(), public.portal_claim(integer), public.portal_report(uuid, boolean, integer) from public, anon, authenticated;
grant execute on function public.portal_feed_tick(), public.portal_claim(integer), public.portal_report(uuid, boolean, integer) to service_role;

-- the owner's side ── p = { org_id, url?, active?, days_back?, rotate? } → { secret? } (a new secret is shown once: on the first save or rotate)
create or replace function public.save_portal_feed(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_org uuid := (p ->> 'org_id')::uuid; v_secret text; v_new boolean; v_url text := nullif(btrim(coalesce(p ->> 'url', '')), '');
begin
  if not public.is_org_owner(v_org) then raise exception 'the portal feed is for the owner' using errcode = '42501'; end if;
  if not public.hub_enabled(v_org) then raise exception 'the integration hub is off' using errcode = '0A000'; end if;
  if v_url is not null and v_url !~ '^https://[^\s]{4,255}$' then raise exception 'the address must start with https://' using errcode = '22023'; end if;
  v_new := not exists (select 1 from public.portal_feeds where org_id = v_org);
  if v_new or coalesce((p ->> 'rotate')::boolean, false) then
    v_secret := 'whsec_' || substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 48);
  end if;
  begin
    insert into public.portal_feeds (org_id, url, secret, active, days_back)
    values (v_org, v_url, coalesce(v_secret, ''), coalesce((p ->> 'active')::boolean, true), coalesce((p ->> 'days_back')::integer, 7))
    on conflict (org_id) do update set url = v_url, secret = coalesce(v_secret, public.portal_feeds.secret),
       active = coalesce((p ->> 'active')::boolean, public.portal_feeds.active), days_back = coalesce((p ->> 'days_back')::integer, public.portal_feeds.days_back),
       fail_count = case when coalesce((p ->> 'active')::boolean, false) then 0 else public.portal_feeds.fail_count end, updated_at = now();
  exception when check_violation or invalid_text_representation then
    raise exception 'the feed settings are not valid' using errcode = '22023';
  end;
  perform public.audit_record(v_org, null, 'settings.change', 'portal_feeds', v_org::text,
    jsonb_build_object('url_set', v_url is not null, 'active', p -> 'active', 'days_back', p -> 'days_back', 'secret', case when v_secret is not null then 'new' end), 'db');
  return case when v_secret is not null then jsonb_build_object('secret', v_secret) else '{}'::jsonb end;
end $$;
create or replace function public.portal_feed_get(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare fd public.portal_feeds%rowtype;
begin
  if not public.is_org_owner(p_org) then raise exception 'the portal feed is for the owner' using errcode = '42501'; end if;
  select * into fd from public.portal_feeds where org_id = p_org;
  return jsonb_build_object(
    'feed', case when fd.org_id is null then null else jsonb_build_object('url', fd.url, 'active', fd.active, 'days_back', fd.days_back,
              'fail_count', fd.fail_count, 'updated_at', fd.updated_at) end,
    'runs', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'store_id', x.store_id, 'store', s.name, 'day', x.day, 'version', x.version,
              'status', x.status, 'tries', x.tries, 'last_status', x.last_status, 'created_at', x.created_at, 'sent_at', x.sent_at) order by x.created_at desc)
            from (select * from public.portal_runs where org_id = p_org order by created_at desc limit 40) x join public.stores s on s.id = x.store_id), '[]'::jsonb));
end $$;
-- p = { org_id, from, to (≤ 93 days, closed days and today) } → the latest version of every shop and day (the file download)
create or replace function public.portal_export(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_org uuid := (p ->> 'org_id')::uuid; v_from date := (p ->> 'from')::date; v_to date := (p ->> 'to')::date; s record; d date; snap jsonb; out jsonb := '[]'::jsonb;
begin
  if not public.is_org_owner(v_org) then raise exception 'the portal feed is for the owner' using errcode = '42501'; end if;
  if v_from is null or v_to is null or v_to < v_from or v_to - v_from > 92 then raise exception 'the range is at most 93 days' using errcode = '22023'; end if;
  for s in select st.id from public.stores st where st.org_id = v_org and st.deleted_at is null order by st.name loop
    for d in select generate_series(v_from, v_to, interval '1 day')::date loop
      snap := public.portal_snapshot(s.id, d);
      out := out || jsonb_build_array((snap -> 'payload') || jsonb_build_object('version', (snap ->> 'version')::integer));
    end loop;
  end loop;
  perform public.audit_record(v_org, null, 'export.report', 'portal_versions', null, jsonb_build_object('from', v_from, 'to', v_to), 'db');
  return out;
end $$;
revoke all on function public.save_portal_feed(jsonb), public.portal_feed_get(uuid), public.portal_export(jsonb) from public, anon;
grant execute on function public.save_portal_feed(jsonb), public.portal_feed_get(uuid), public.portal_export(jsonb) to authenticated, service_role;

-- the pull (service role; the handler has checked the API key and its `daily` scope) → every shop of the business for that date
create or replace function public.api_daily(p_org uuid, p_date date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; snap jsonb; out jsonb := '[]'::jsonb;
begin
  if p_date is null or p_date > (now() at time zone 'Asia/Bangkok')::date or p_date < (now() at time zone 'Asia/Bangkok')::date - 400 then
    raise exception 'the date is not valid' using errcode = '22023';
  end if;
  for s in select st.id from public.stores st where st.org_id = p_org and st.deleted_at is null order by st.name loop
    snap := public.portal_snapshot(s.id, p_date);
    out := out || jsonb_build_array(jsonb_build_object('version', (snap ->> 'version')::integer, 'data', snap -> 'payload'));
  end loop;
  return out;
end $$;
revoke all on function public.api_daily(uuid, date) from public, anon, authenticated;
grant execute on function public.api_daily(uuid, date) to service_role;
