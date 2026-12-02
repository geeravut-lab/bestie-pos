-- Demo for the room plans (owner order 2 Dec 2026; needs migration 96): Sing Along's karaoke rooms and Palm Resort's rooms
-- placed where they would really be — two big VIP rooms along the corridor and the small room across it; four bungalows,
-- three along the beach and one by the garden. Written through save_room_layout as the owner would. Safe to run again.
do $$
declare
  o text := 'owner.demo@bestiedemo.example';
  v_sa uuid := demo.store('Sing Along');
  v_pr uuid := demo.store('Palm Resort');
  r record;
  v_rooms jsonb := '[]';
begin
  if v_sa is not null then
    for r in select k.id, v.x, v.y, v.w, v.h from (values
      ('VIP 1', 60, 60, 420, 260), ('VIP 2', 60, 400, 420, 260), ('Mini', 580, 60, 320, 200)
    ) v(name, x, y, w, h) join public.karaoke_rooms k on k.store_id = v_sa and k.name = v.name loop
      v_rooms := v_rooms || jsonb_build_object('id', r.id, 'x', r.x, 'y', r.y, 'w', r.w, 'h', r.h);
    end loop;
    perform demo.val(o, format($q$select public.save_room_layout(jsonb_build_object('kind', 'karaoke', 'store_id', %L, 'rooms', %L::jsonb))::text$q$, v_sa, v_rooms));
  end if;
  v_rooms := '[]';
  if v_pr is not null then
    for r in select k.id, v.x, v.y, v.w, v.h from (values
      ('101', 40, 60, 280, 200), ('102', 360, 60, 280, 200), ('103', 680, 60, 280, 200), ('104', 360, 420, 280, 200)
    ) v(name, x, y, w, h) join public.folio_rooms k on k.store_id = v_pr and k.name = v.name loop
      v_rooms := v_rooms || jsonb_build_object('id', r.id, 'x', r.x, 'y', r.y, 'w', r.w, 'h', r.h);
    end loop;
    perform demo.val(o, format($q$select public.save_room_layout(jsonb_build_object('kind', 'folio', 'store_id', %L, 'rooms', %L::jsonb))::text$q$, v_pr, v_rooms));
  end if;
end $$;
