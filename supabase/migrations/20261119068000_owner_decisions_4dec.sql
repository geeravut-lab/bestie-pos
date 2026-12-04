-- Bestie POS · migration 113 · owner decisions of 4 Dec 2026 (the three recommended options).
--  1. The built-in Manager role gets `price.override`, so a manager can add an off-menu dish and approve one for a cashier with
--     their PIN (`offmenu_approvers` / `add_offmenu_with_manager` already accept anyone holding it). New organisations too.
--  2. Stock on by default for restaurants and cafés is a registry change only (packages/core); nothing in the database mirrors
--     the stock module's default.
--  3. Food-safety checklists can be RESTRICTED: their answers (and the notes and photos of their runs) are readable only by people
--     who set checklists up (`fs_can_manage`: owner, `stock.manage`, `report.view`). The ready-made "staff hygiene" checklist is
--     restricted by default and every hygiene checklist a shop already added becomes restricted. Everybody still sees that the
--     check was done on time / late / missed (no content).

-- 1 ── Manager may override prices ─────────────────────────────────────────────────────────────────────────────────────────────
update public.roles set permissions = array_append(permissions, 'price.override')
 where built_in = 'manager' and not ('price.override' = any (permissions));

create or replace function public.roles_defaults() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.built_in in ('manager', 'cashier') and not ('drawer.open' = any (new.permissions)) then
    new.permissions := array_append(new.permissions, 'drawer.open');
  end if;
  if new.built_in = 'manager' then
    if not ('stock.manage' = any (new.permissions)) then new.permissions := array_append(new.permissions, 'stock.manage'); end if;
    if not ('stock.view' = any (new.permissions)) then new.permissions := array_append(new.permissions, 'stock.view'); end if;
    if not ('price.override' = any (new.permissions)) then new.permissions := array_append(new.permissions, 'price.override'); end if;
  end if;
  return new;
end $$;

-- 3 ── Restricted checklists ───────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.food_safety_templates add column if not exists restricted boolean not null default false;
update public.food_safety_templates set restricted = true where preset = 'hygiene' and not restricted;

create or replace function public.food_safety_templates_restrict() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.preset = 'hygiene' then new.restricted := true; end if;   -- the ready-made hygiene list starts restricted
  return new;
end $$;
create trigger food_safety_templates_restrict_trg before insert on public.food_safety_templates
  for each row execute function public.food_safety_templates_restrict();

-- may this person read the answers of that checklist?
create or replace function public.fs_can_read_answers(p_template uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.food_safety_templates t
                  where t.id = p_template and public.can_access_store(t.org_id, t.store_id)
                    and (not t.restricted or public.fs_can_manage(t.store_id)))
$$;
revoke all on function public.fs_can_read_answers(uuid) from public, anon;
grant execute on function public.fs_can_read_answers(uuid) to authenticated, service_role;

drop policy if exists food_safety_runs_read on public.food_safety_runs;
create policy food_safety_runs_read on public.food_safety_runs for select to authenticated
  using (public.can_access_store(org_id, store_id) and public.fs_can_read_answers(template_id));
drop policy if exists food_safety_answers_read on public.food_safety_answers;
create policy food_safety_answers_read on public.food_safety_answers for select to authenticated
  using (public.can_access_store(org_id, store_id)
         and exists (select 1 from public.food_safety_runs r where r.id = run_id and public.fs_can_read_answers(r.template_id)));

-- switch it on / off for one checklist (owner / checklist managers; audited)
create or replace function public.set_food_safety_restricted(p_template uuid, p_restricted boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.food_safety_templates%rowtype;
begin
  select * into t from public.food_safety_templates where id = p_template;
  if not found or not public.fs_can_manage(t.store_id) then
    raise exception 'checklists are set up by the owner or a manager' using errcode = '42501';
  end if;
  update public.food_safety_templates set restricted = coalesce(p_restricted, false), updated_at = now() where id = t.id;
  perform public.audit_record(t.org_id, t.store_id, 'settings.change', 'food_safety_templates', t.id::text,
    jsonb_build_object('restricted', coalesce(p_restricted, false)), 'db');
end $$;
revoke all on function public.set_food_safety_restricted(uuid, boolean) from public, anon;
grant execute on function public.set_food_safety_restricted(uuid, boolean) to authenticated, service_role;

-- the record and the photo reader (security definer) apply the same rule; patched from their current bodies
do $$
declare d text; n text;
begin
  select pg_get_functiondef('public.food_safety_log(jsonb)'::regprocedure) into d;
  n := replace(d,
    'from public.food_safety_runs r left join public.staff st on st.id = r.staff_id
   where r.store_id = s.id and',
    'from public.food_safety_runs r left join public.staff st on st.id = r.staff_id
   where r.store_id = s.id and public.fs_can_read_answers(r.template_id) and');
  n := replace(n, '''preset'', t.preset, ''active'', t.active,', '''preset'', t.preset, ''restricted'', t.restricted, ''active'', t.active,');
  if n = d or position('fs_can_read_answers' in n) = 0 or position('''restricted''' in n) = 0 then
    raise exception 'food_safety_log was not patched';
  end if;
  execute n;

  select pg_get_functiondef('public.food_safety_photo(uuid)'::regprocedure) into d;
  n := replace(d,
    'if not (public.fs_can_log(ph.store_id) or public.fs_can_manage(ph.store_id)) then',
    'if not (public.fs_can_log(ph.store_id) or public.fs_can_manage(ph.store_id))
     or not exists (select 1 from public.food_safety_answers a join public.food_safety_runs r on r.id = a.run_id
                     where a.id = ph.answer_id and public.fs_can_read_answers(r.template_id)) then');
  if n = d then raise exception 'food_safety_photo was not patched'; end if;
  execute n;
end $$;
