-- Migration 96 — karaoke rooms and resort rooms placed where they really are (owner order 2 Dec 2026: "the same plan as the
-- tables"). A room may carry a position and a size on the plan, in the same logical units as the tables (a 1000-wide
-- canvas, 10-unit grid). No position = not arranged yet: the screen puts the room on a free spot. Positions are written
-- only through `save_room_layout` (menu.edit in that shop, the same right that edits the rooms), audited.

alter table public.karaoke_rooms
  add column pos_x  integer check (pos_x between 0 and 3000),
  add column pos_y  integer check (pos_y between 0 and 3000),
  add column width  integer check (width between 40 and 600),
  add column height integer check (height between 40 and 600),
  add constraint karaoke_rooms_pos_pair check ((pos_x is null) = (pos_y is null));
grant select (pos_x, pos_y, width, height) on public.karaoke_rooms to authenticated;

alter table public.folio_rooms
  add column pos_x  integer check (pos_x between 0 and 3000),
  add column pos_y  integer check (pos_y between 0 and 3000),
  add column width  integer check (width between 40 and 600),
  add column height integer check (height between 40 and 600),
  add constraint folio_rooms_pos_pair check ((pos_x is null) = (pos_y is null));

-- p = { kind: 'karaoke' | 'folio', store_id, rooms: [ { id, x, y, w, h } ] }   (menu.edit in that shop; at most 200 rooms)
create or replace function public.save_room_layout(p jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s      public.stores%rowtype;
  v_kind text := p ->> 'kind';
  r      jsonb;
  v_n    integer := 0;
begin
  if v_kind not in ('karaoke', 'folio') then raise exception 'unknown kind of room' using errcode = '22023'; end if;
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_edit_menu(s.id) then
    raise exception 'arranging rooms needs menu.edit in this shop' using errcode = '42501';
  end if;
  if jsonb_typeof(p -> 'rooms') <> 'array' or jsonb_array_length(p -> 'rooms') > 200 then
    raise exception 'rooms must be a list of at most 200' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(p -> 'rooms') loop
    if v_kind = 'karaoke' then
      update public.karaoke_rooms
         set pos_x = (r ->> 'x')::integer, pos_y = (r ->> 'y')::integer, width = (r ->> 'w')::integer, height = (r ->> 'h')::integer
       where id = (r ->> 'id')::uuid and store_id = s.id;
    else
      update public.folio_rooms
         set pos_x = (r ->> 'x')::integer, pos_y = (r ->> 'y')::integer, width = (r ->> 'w')::integer, height = (r ->> 'h')::integer
       where id = (r ->> 'id')::uuid and store_id = s.id;
    end if;
    if not found then raise exception 'unknown room' using errcode = '22023'; end if;
    v_n := v_n + 1;
  end loop;
  perform public.audit_record(s.org_id, s.id, 'settings.change',
    case v_kind when 'karaoke' then 'karaoke_rooms' else 'folio_rooms' end, s.id::text,
    jsonb_build_object('room_layout', v_n), 'db');
  return v_n;
end $$;
revoke all on function public.save_room_layout(jsonb) from public, anon;
grant execute on function public.save_room_layout(jsonb) to authenticated, service_role;
