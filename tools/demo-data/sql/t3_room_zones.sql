-- Demo for areas / floors and the spa's room plan (owner order 3 Dec 2026; needs migration 97): Palm Resort's bungalows
-- split into "Beach" and "Garden", Sing Along's rooms on "Floor 1" and "Floor 2", and Lotus Spa's rooms and beds placed
-- on the plan in "Ground floor" and "Garden sala" (two more places are added if missing). Written as the owner would:
-- resources through the table (RLS, menu.edit), positions and areas through save_room_layout. Safe to run again.
do $$
declare
  o text := 'owner.demo@bestiedemo.example';
  v_sa uuid := demo.store('Sing Along');
  v_pr uuid := demo.store('Palm Resort');
  v_ls uuid := demo.store('Lotus Spa');
  r record;
  v_rooms jsonb := '[]';
begin
  if v_pr is not null then
    for r in select k.id, v.x, v.y, v.w, v.h, v.z from (values
      ('101', 40, 60, 280, 200, 'Beach'), ('102', 360, 60, 280, 200, 'Beach'), ('103', 680, 60, 280, 200, 'Beach'),
      ('104', 40, 60, 320, 220, 'Garden')
    ) v(name, x, y, w, h, z) join public.folio_rooms k on k.store_id = v_pr and k.name = v.name loop
      v_rooms := v_rooms || jsonb_build_object('id', r.id, 'x', r.x, 'y', r.y, 'w', r.w, 'h', r.h, 'zone', r.z);
    end loop;
    perform demo.val(o, format($q$select public.save_room_layout(jsonb_build_object('kind', 'folio', 'store_id', %L, 'rooms', %L::jsonb))::text$q$, v_pr, v_rooms));
  end if;
  v_rooms := '[]';
  if v_sa is not null then
    for r in select k.id, v.x, v.y, v.w, v.h, v.z from (values
      ('VIP 1', 60, 60, 420, 260, 'Floor 1'), ('VIP 2', 520, 60, 420, 260, 'Floor 1'), ('Mini', 60, 60, 320, 200, 'Floor 2')
    ) v(name, x, y, w, h, z) join public.karaoke_rooms k on k.store_id = v_sa and k.name = v.name loop
      v_rooms := v_rooms || jsonb_build_object('id', r.id, 'x', r.x, 'y', r.y, 'w', r.w, 'h', r.h, 'zone', r.z);
    end loop;
    perform demo.val(o, format($q$select public.save_room_layout(jsonb_build_object('kind', 'karaoke', 'store_id', %L, 'rooms', %L::jsonb))::text$q$, v_sa, v_rooms));
  end if;
  v_rooms := '[]';
  if v_ls is not null then
    perform demo.val(o, format($q$insert into public.resources (org_id, store_id, name, kind, sort)
      select s.org_id, s.id, v.name, v.kind, v.sort from public.stores s,
        (values ('Bed B', 'bed', 21), ('Couple room', 'room', 22)) v(name, kind, sort)
       where s.id = %L and not exists (select 1 from public.resources r where r.store_id = s.id and r.name = v.name and r.deleted_at is null)
      returning 'ok'$q$, v_ls));
    for r in select k.id, v.x, v.y, v.w, v.h, v.z from (values
      ('Room 1', 40, 60, 300, 220, 'Ground floor'), ('Couple room', 380, 60, 360, 220, 'Ground floor'),
      ('Bed A', 60, 80, 220, 140, 'Garden sala'), ('Bed B', 320, 80, 220, 140, 'Garden sala')
    ) v(name, x, y, w, h, z) join public.resources k on k.store_id = v_ls and k.name = v.name and k.deleted_at is null loop
      v_rooms := v_rooms || jsonb_build_object('id', r.id, 'x', r.x, 'y', r.y, 'w', r.w, 'h', r.h, 'zone', r.z);
    end loop;
    perform demo.val(o, format($q$select public.save_room_layout(jsonb_build_object('kind', 'resource', 'store_id', %L, 'rooms', %L::jsonb))::text$q$, v_ls, v_rooms));
  end if;
end $$;
