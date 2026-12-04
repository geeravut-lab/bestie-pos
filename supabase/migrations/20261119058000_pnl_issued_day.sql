-- Daily P&L: a sale belongs to the day its receipt was ISSUED (migration 103; owner order 4 Dec 2026).
-- Migration 102 read receipts and sale moves by the time the server stored them. A cash bill closed on an offline till carries
-- its real time in receipts.issued_at and reaches the server when the till is back online (up to two days later), and its stock
-- moves are booked when the server sees the bill paid; both then counted on the sync day. Now the day's sales are the receipts
-- ISSUED that day and the day's food cost is the sale moves of THOSE bills, so sales and their cost always land on the same day.
-- Every other move (waste, goods in, counts, places, returns) still belongs to the moment it was booked. Nothing is stored, so
-- past days simply read correctly from now on.

create index if not exists receipts_store_issued_idx on public.receipts (store_id, issued_at);

create or replace function public.pnl_day_core(p_store uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  st public.store_pnl_settings;
  v_from timestamptz := (p_day::timestamp) at time zone 'Asia/Bangkok';
  v_to timestamptz := ((p_day + 1)::timestamp) at time zone 'Asia/Bangkok';
  v_sales bigint; v_bills integer; v_food bigint; v_waste bigint; v_staff bigint; v_places bigint; v_shrink bigint;
  v_purch bigint; v_heads integer; v_exp bigint := 0; v_cats jsonb := '{}'::jsonb; e public.shop_expenses; x bigint;
  v_gross bigint; v_net bigint; v_p30 bigint; v_w30 bigint; v_food_bps integer; v_net_bps integer; v_waste_bps integer; v_win boolean;
begin
  st := public.pnl_settings(p_store);
  select coalesce(sum(r.net_before_vat), 0), count(*) into v_sales, v_bills
    from public.receipts r where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to;
  -- the moves of the day by what they were, valued at their FIFO lots
  -- a sale's ingredients belong to the day its receipt was ISSUED (an offline bill synced the next morning, or paid at 00:10
  -- for a dinner, stays with its sale); every other move belongs to the moment it was booked
  with sold as (
    select r.order_id from public.receipts r
     where r.store_id = p_store and r.issued_at >= v_from and r.issued_at < v_to),
  mv as (
    select m.kind, m.qty_delta, m.place_id, pl.purpose, public.stock_move_value(m.id) as val
      from public.stock_moves m left join public.stock_places pl on pl.id = m.place_id
     where m.store_id = p_store and m.kind = 'sale' and m.order_id in (select order_id from sold)
    union all
    select m.kind, m.qty_delta, m.place_id, pl.purpose, public.stock_move_value(m.id) as val
      from public.stock_moves m left join public.stock_places pl on pl.id = m.place_id
     where m.store_id = p_store and m.created_at >= v_from and m.created_at < v_to
       and not (m.kind = 'sale' and m.order_id is not null
                and exists (select 1 from public.receipts r where r.order_id = m.order_id)))
  select coalesce(sum(val) filter (where place_id is null and kind = 'sale'), 0) - coalesce(sum(val) filter (where place_id is null and kind = 'return'), 0),
         coalesce(sum(val) filter (where kind = 'waste' and (purpose is null or purpose <> 'staff_food')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where purpose = 'staff_food' and kind in ('use', 'waste', 'count')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is not null and purpose <> 'staff_food' and kind in ('use', 'count')), 0),
         coalesce(sum(case when qty_delta < 0 then val else -val end) filter (where place_id is null and kind = 'count'), 0),
         coalesce(sum(val) filter (where place_id is null and kind = 'receive'), 0)
    into v_food, v_waste, v_staff, v_places, v_shrink, v_purch
    from mv;
  select count(distinct t.staff_id) into v_heads from public.time_entries t
   where t.store_id = p_store and t.clock_in >= v_from and t.clock_in < v_to;
  for e in select * from public.shop_expenses where store_id = p_store loop
    x := public.expense_on_day(e, p_day, v_sales, v_purch, v_heads);
    if x <> 0 then
      v_exp := v_exp + x;
      v_cats := jsonb_set(v_cats, array[e.category], to_jsonb(coalesce((v_cats ->> e.category)::bigint, 0) + x));
    end if;
  end loop;
  v_gross := v_sales - v_food;
  v_net := v_gross - v_waste - v_staff - v_places - v_shrink - v_exp;
  -- the waste band is read over 30 days (one day's waste against one day's purchases says little)
  select coalesce(sum(public.stock_move_value(m.id)) filter (where m.kind = 'receive' and m.place_id is null), 0),
         coalesce(sum(public.stock_move_value(m.id)) filter (where m.kind = 'waste'), 0)
    into v_p30, v_w30
    from public.stock_moves m where m.store_id = p_store and m.kind in ('receive', 'waste')
     and m.created_at >= v_to - interval '30 days' and m.created_at < v_to;
  v_food_bps := case when v_sales > 0 then round(v_food * 10000.0 / v_sales) end;
  v_net_bps := case when v_sales > 0 then round(v_net * 10000.0 / v_sales) end;
  v_waste_bps := case when v_p30 > 0 then round(v_w30 * 10000.0 / v_p30) end;
  v_win := v_sales > 0 and case st.win_rule
    when 'net_margin' then v_net_bps >= st.net_margin_target_bps
    when 'food_cost' then v_food_bps <= st.food_cost_target_bps
    when 'sales' then st.sales_target > 0 and v_sales >= st.sales_target
    else v_net_bps >= st.net_margin_target_bps and v_food_bps <= st.food_cost_target_bps end;
  return jsonb_build_object(
    'day', p_day, 'sales', v_sales, 'bills', v_bills, 'food_cost', v_food, 'gross', v_gross,
    'waste', v_waste, 'staff_food', v_staff, 'places', v_places, 'shrinkage', v_shrink, 'purchases', v_purch, 'heads', v_heads,
    'expenses', v_exp, 'by_category', v_cats, 'net', v_net,
    'food_cost_bps', v_food_bps, 'net_bps', v_net_bps, 'waste_30_bps', v_waste_bps,
    'flags', to_jsonb(array_remove(array[
      case when v_food_bps > st.food_cost_target_bps then 'food_cost' end,
      case when v_sales > 0 and v_net < 0 then 'loss' end,
      case when v_waste_bps > st.waste_high_bps then 'waste_high' end,
      case when st.sales_target > 0 and v_sales > 0 and v_sales < st.sales_target then 'sales_low' end], null)),
    'win', v_win);
end $$;
revoke all on function public.pnl_day_core(uuid, date) from public, anon, authenticated;
grant execute on function public.pnl_day_core(uuid, date) to service_role;
