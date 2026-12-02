-- Demo for the till redesign (owner order 2 Dec 2026; needs migration 94): menu sections at Island Kitchen and Breeze Café,
-- and Island Kitchen's floor plan laid out as a real restaurant (Indoor: four round two-seaters along the wall, two
-- four-seat tables; Beach: four tables on the sand). Written as the owner would (RLS applies). Safe to run again.
do $$
declare
  o text := 'owner.demo@bestiedemo.example';
  r record;
begin
  for r in select * from (values
    ('Island Kitchen', 'อาหารเรียกน้ำย่อย', 'อาหาร', 'Food'),
    ('Island Kitchen', 'จานหลัก', 'อาหาร', 'Food'),
    ('Island Kitchen', 'เครื่องดื่ม', 'เครื่องดื่ม', 'Drinks'),
    ('Island Kitchen', 'ของหวาน', 'ของหวาน', 'Desserts'),
    ('Breeze Café', 'กาแฟ', 'เครื่องดื่ม', 'Drinks'),
    ('Breeze Café', 'ชาและเครื่องดื่มอื่น ๆ', 'เครื่องดื่ม', 'Drinks'),
    ('Breeze Café', 'เบเกอรี่', 'เบเกอรี่', 'Bakery')
  ) v(store_name, cat, th, en) loop
    perform demo.run(o, format(
      $q$update public.menu_categories set section = jsonb_build_object('th', %L, 'en', %L)
         where store_id = %L and name ->> 'th' = %L and deleted_at is null$q$,
      r.th, r.en, demo.store(r.store_name), r.cat));
  end loop;

  for r in select * from (values
    -- name, x, y, w, h, shape, rotation
    ('T1', 70, 90, 130, 130, 'round', 0),
    ('T2', 70, 330, 130, 130, 'round', 0),
    ('T3', 70, 570, 130, 130, 'round', 0),
    ('T4', 70, 810, 130, 130, 'round', 0),
    ('T5', 470, 160, 240, 130, 'rect', 0),
    ('T6', 470, 520, 240, 130, 'sofa', 0),
    ('B1', 110, 110, 220, 130, 'rect', 0),
    ('B2', 600, 110, 220, 130, 'rect', 0),
    ('B3', 110, 470, 220, 130, 'rect', 0),
    ('B4', 600, 470, 220, 130, 'round', 0)
  ) v(tname, x, y, w, h, shape, rot) loop
    perform demo.run(o, format(
      $q$update public.dining_tables set pos_x = %s, pos_y = %s, width = %s, height = %s, shape = %L, rotation = %s
         where store_id = %L and name = %L and deleted_at is null$q$,
      r.x, r.y, r.w, r.h, r.shape, r.rot, demo.store('Island Kitchen'), r.tname));
  end loop;
end $$;
