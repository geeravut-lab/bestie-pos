-- Migration 97 — areas / floors for rooms, and a plan for spa / salon rooms, beds and chairs (owner order 3 Dec 2026:
-- "rooms and beds should be built and arranged by area / floor, like the tables of a restaurant").
--
-- (1) A karaoke room, a resort room and a spa / salon resource carry a `zone` (an area or a floor, free text up to 40
--     characters, '' = no area). The plan shows one tab per zone, like the floor plan's zones.
-- (2) A resource (room, bed, chair) gets a position and a size on the same 1000-wide plan as the tables and rooms.
-- (3) `save_room_layout` learns the kind 'resource' and an optional `zone` per room; it stays the only way to write a
--     karaoke / resort room's position or zone (menu.edit in that shop, audited). Resources are also writable through
--     their own table (the Stylists and rooms page), as before.

alter table public.karaoke_rooms
  add column zone text not null default '' check (length(zone) <= 40);
grant select (zone) on public.karaoke_rooms to authenticated;

alter table public.folio_rooms
  add column zone text not null default '' check (length(zone) <= 40);

alter table public.resources
  add column zone   text not null default '' check (length(zone) <= 40),
  add column pos_x  integer check (pos_x between 0 and 3000),
  add column pos_y  integer check (pos_y between 0 and 3000),
  add column width  integer check (width between 40 and 600),
  add column height integer check (height between 40 and 600),
  add constraint resources_pos_pair check ((pos_x is null) = (pos_y is null));

-- p = { kind: 'karaoke' | 'folio' | 'resource', store_id, rooms: [ { id, x, y, w, h, zone? } ] }
--     (menu.edit in that shop; at most 200 rooms; a zone is trimmed and cut to 40 characters)
create or replace function public.save_room_layout(p jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s      public.stores%rowtype;
  v_kind text := p ->> 'kind';
  r      jsonb;
  v_zone text;
  v_n    integer := 0;
begin
  if v_kind not in ('karaoke', 'folio', 'resource') then
    raise exception 'unknown kind of room' using errcode = '22023';
  end if;
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_edit_menu(s.id) then
    raise exception 'arranging rooms needs menu.edit in this shop' using errcode = '42501';
  end if;
  if jsonb_typeof(p -> 'rooms') <> 'array' or jsonb_array_length(p -> 'rooms') > 200 then
    raise exception 'rooms must be a list of at most 200' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(p -> 'rooms') loop
    v_zone := case when r ? 'zone' then left(btrim(coalesce(r ->> 'zone', '')), 40) end;
    if v_kind = 'karaoke' then
      update public.karaoke_rooms
         set pos_x = (r ->> 'x')::integer, pos_y = (r ->> 'y')::integer, width = (r ->> 'w')::integer,
             height = (r ->> 'h')::integer, zone = coalesce(v_zone, zone)
       where id = (r ->> 'id')::uuid and store_id = s.id;
    elsif v_kind = 'folio' then
      update public.folio_rooms
         set pos_x = (r ->> 'x')::integer, pos_y = (r ->> 'y')::integer, width = (r ->> 'w')::integer,
             height = (r ->> 'h')::integer, zone = coalesce(v_zone, zone)
       where id = (r ->> 'id')::uuid and store_id = s.id;
    else
      update public.resources
         set pos_x = (r ->> 'x')::integer, pos_y = (r ->> 'y')::integer, width = (r ->> 'w')::integer,
             height = (r ->> 'h')::integer, zone = coalesce(v_zone, zone)
       where id = (r ->> 'id')::uuid and store_id = s.id and deleted_at is null;
    end if;
    if not found then raise exception 'unknown room' using errcode = '22023'; end if;
    v_n := v_n + 1;
  end loop;
  perform public.audit_record(s.org_id, s.id, 'settings.change',
    case v_kind when 'karaoke' then 'karaoke_rooms' when 'folio' then 'folio_rooms' else 'resources' end, s.id::text,
    jsonb_build_object('room_layout', v_n), 'db');
  return v_n;
end $$;
revoke all on function public.save_room_layout(jsonb) from public, anon;
grant execute on function public.save_room_layout(jsonb) to authenticated, service_role;
