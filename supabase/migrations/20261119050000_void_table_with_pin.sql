-- Migration 95 — cancel a table's bill with a manager's PIN (owner order 2 Dec 2026, the floor plan's table sheet).
-- The whole open bill is cancelled (status void, every line void) when a person who may void (owner, or a role with
-- `order.void`) types their PIN on the till. Same rules as cancelling one sent line (void_line_with_manager): a wrong
-- PIN is an ANSWER, never an exception (the lock-out counter must survive), the approver is recorded in the audit
-- event, nothing stays unlocked on the tablet. A bill that already holds money (a held PromptPay / card share, a
-- deposit) or has a payment waiting cannot be cancelled this way: that money must be settled first.

-- p = { order_id, reason, manager_id (staff), manager_pin }
create or replace function public.void_order_with_manager(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  o        public.orders%rowtype;
  m        public.staff%rowtype;
  v_ok     boolean;
  v_check  text;
  v_reason text := left(btrim(coalesce(p ->> 'reason', '')), 100);
  v_lines  integer;
  v_amount bigint;
begin
  select * into o from public.orders where id = (p ->> 'order_id')::uuid for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  if not (public.has_permission(o.org_id, 'order.create') and public.can_access_store(o.org_id, o.store_id)) then
    raise exception 'changing a bill needs order.create' using errcode = '42501';
  end if;
  if o.status = 'void' then return jsonb_build_object('ok', true, 'replay', true); end if;
  if o.status = 'paid' then raise exception 'a paid bill is returned, not cancelled' using errcode = '23514'; end if;
  if length(v_reason) = 0 then raise exception 'a reason is required' using errcode = '22023'; end if;
  if public.order_held_total(o.id) > 0 then
    raise exception 'a part of this bill is already paid' using errcode = '55006';
  end if;
  if exists (select 1 from public.payment_attempts a where a.order_id = o.id and a.status in ('created', 'pending')) then
    raise exception 'a payment is waiting on this bill' using errcode = '55006';
  end if;

  select * into m from public.staff s where s.id = (p ->> 'manager_id')::uuid and s.org_id = o.org_id and s.active;
  if not found then raise exception 'approver not found' using errcode = '28000'; end if;
  select exists (select 1 from public.roles r where r.id = m.role_id and (r.built_in = 'owner' or 'order.void' = any (r.permissions))) into v_ok;
  if not v_ok then raise exception 'that person cannot approve a void' using errcode = '28000'; end if;
  v_check := public.verify_staff_pin(m.id, coalesce(p ->> 'manager_pin', ''));
  if v_check <> 'ok' then
    return jsonb_build_object('ok', false, 'replay', false);
  end if;

  select count(*), coalesce(sum(l.unit_price * l.quantity), 0) into v_lines, v_amount
    from public.order_lines l where l.order_id = o.id and l.status <> 'void';
  perform set_config('bestie.approved_by', m.id::text, true);
  update public.order_lines set status = 'void', void_reason = v_reason where order_id = o.id and status <> 'void';
  update public.orders set status = 'void', note = left(v_reason, 200), closed_at = now() where id = o.id;
  perform set_config('bestie.approved_by', '', true);
  perform public.audit_record(o.org_id, o.store_id, 'order.void', 'orders', o.id::text,
    jsonb_build_object('number', o.number, 'table_id', o.table_id, 'lines', v_lines, 'amount', v_amount,
                       'reason', v_reason, 'approved_by', m.id, 'whole_bill', true), 'db');
  return jsonb_build_object('ok', true, 'replay', false);
end $$;
revoke all on function public.void_order_with_manager(jsonb) from public, anon;
grant execute on function public.void_order_with_manager(jsonb) to authenticated, service_role;
