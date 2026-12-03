-- RECIPES for every food and drink shop of the demo (owner order 3 Dec): every menu item of Island Kitchen,
-- Breeze Café (group) and Palm Beach Café (second business) gets a recipe, so Menu profitability (/menu-profit)
-- and the cost / margin column of Stock → Recipes show real figures for the whole menu.
-- Ingredients are created with an opening stock (goods in) when they do not exist yet; recipe lines are added
-- only when missing, so this step is safe to run again and never changes what a person typed.
-- Costs are satang per 1,000 base units (per kg / litre / 1,000 pieces), Koh Phangan wholesale prices, late 2026.
-- Everything is written AS the shop's owner (RLS and the stock permissions apply).

create or replace function demo.ingredient(p_email text, p_store text, p_th text, p_en text, p_unit text,
                                           p_cost bigint, p_low int, p_qty int) returns void language plpgsql as $$
declare v_item uuid;
begin
  if exists (select 1 from public.stock_items where store_id = demo.store(p_store) and name ->> 'th' = p_th and deleted_at is null) then
    return;
  end if;
  perform demo.run(p_email, format($q$insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000, low_at)
    values (%L, %L, jsonb_build_object('th', %L, 'en', %L), %L, %s, %s)$q$, demo.org(), demo.store(p_store), p_th, p_en, p_unit, p_cost, p_low));
  select id into v_item from public.stock_items where store_id = demo.store(p_store) and name ->> 'th' = p_th and deleted_at is null;
  perform demo.val(p_email, format($q$select public.stock_move(jsonb_build_object('item_id', %L, 'kind', 'receive',
    'quantity', %s, 'cost_per_1000', %s, 'note', 'opening stock'))::text$q$, v_item, p_qty, p_cost));
end $$;

create or replace function demo.recipe(p_email text, p_store text, p_dish text, p_ingredient text, p_qty int) returns void language plpgsql as $$
declare v_dish uuid := demo.item(p_store, p_dish); v_item uuid;
begin
  select id into v_item from public.stock_items where store_id = demo.store(p_store) and name ->> 'th' = p_ingredient and deleted_at is null;
  if v_dish is null or v_item is null then
    raise notice 'skip recipe % / % at % (dish or ingredient missing)', p_dish, p_ingredient, p_store;
    return;
  end if;
  if exists (select 1 from public.recipe_lines where menu_item_id = v_dish and item_id = v_item) then return; end if;
  perform demo.run(p_email, format($q$insert into public.recipe_lines (org_id, store_id, menu_item_id, item_id, quantity)
    values (%L, %L, %L, %L, %s)$q$, demo.org(), demo.store(p_store), v_dish, v_item, p_qty));
end $$;

do $$
declare
  oa text := 'owner.demo@bestiedemo.example';
  ob text := 'owner.beach.demo@bestiedemo.example';
  r record;
begin
  perform set_config('demo.org_name', '', true); -- the demo group

  -- ── ingredients (store, Thai, English, unit, cost per 1,000 units in satang, low level, opening stock) ──
  for r in select * from (values
    -- Island Kitchen (the first five already exist from the setup step)
    ('Island Kitchen', 'เส้นจันท์', 'Rice noodle', 'g', 4000, 3000, 20000),
    ('Island Kitchen', 'กุ้งสด', 'Fresh prawns', 'g', 28000, 2000, 8000),
    ('Island Kitchen', 'หมูสับ', 'Minced pork', 'g', 15000, 2000, 10000),
    ('Island Kitchen', 'ข้าวสาร', 'Rice', 'g', 3200, 5000, 40000),
    ('Island Kitchen', 'น้ำมันพืช', 'Vegetable oil', 'ml', 5000, 2000, 10000),
    ('Island Kitchen', 'ไข่ไก่', 'Eggs', 'pcs', 450000, 30, 180),
    ('Island Kitchen', 'ถั่วลิสงคั่ว', 'Roasted peanuts', 'g', 12000, 500, 3000),
    ('Island Kitchen', 'ผักสด', 'Fresh vegetables', 'g', 6000, 2000, 10000),
    ('Island Kitchen', 'เครื่องปรุงรวม', 'Seasoning (fish sauce, sugar, sauces)', 'g', 8000, 1000, 6000),
    ('Island Kitchen', 'ใบกะเพรา', 'Holy basil', 'g', 15000, 200, 1000),
    ('Island Kitchen', 'เห็ดฟาง', 'Straw mushrooms', 'g', 8000, 500, 3000),
    ('Island Kitchen', 'สมุนไพรต้มยำ', 'Tom yum herbs (galangal, lemongrass, lime leaf)', 'g', 10000, 500, 3000),
    ('Island Kitchen', 'น้ำพริกเผา', 'Chilli paste', 'g', 15000, 300, 2000),
    ('Island Kitchen', 'สะโพกไก่', 'Chicken thigh', 'g', 9000, 2000, 10000),
    ('Island Kitchen', 'กะทิ', 'Coconut milk', 'ml', 7000, 2000, 12000),
    ('Island Kitchen', 'พริกแกงเขียวหวาน', 'Green curry paste', 'g', 20000, 300, 2000),
    ('Island Kitchen', 'ปลากะพงทั้งตัว', 'Whole sea bass', 'g', 22000, 2000, 9000),
    ('Island Kitchen', 'ซอสมะขาม', 'Tamarind sauce', 'g', 9000, 500, 3000),
    ('Island Kitchen', 'แผ่นปอเปี๊ยะ', 'Spring roll sheets', 'pcs', 100000, 50, 300),
    ('Island Kitchen', 'วุ้นเส้น', 'Glass noodles', 'g', 8000, 500, 3000),
    ('Island Kitchen', 'มะละกอดิบ', 'Green papaya', 'g', 3000, 2000, 8000),
    ('Island Kitchen', 'ข้าวเหนียว', 'Sticky rice', 'g', 4500, 2000, 10000),
    ('Island Kitchen', 'มะม่วงน้ำดอกไม้', 'Ripe mango', 'g', 6000, 2000, 8000),
    ('Island Kitchen', 'ไอศกรีมกะทิ (ถัง)', 'Coconut ice cream (tub)', 'ml', 12000, 2000, 8000),
    ('Island Kitchen', 'ผงชาไทย', 'Thai tea powder', 'g', 30000, 300, 2000),
    ('Island Kitchen', 'นมข้นหวาน', 'Sweetened condensed milk', 'g', 6000, 1000, 5000),
    ('Island Kitchen', 'นมจืดระเหย', 'Evaporated milk', 'ml', 5000, 1000, 5000),
    ('Island Kitchen', 'น้ำแข็ง', 'Ice', 'g', 300, 10000, 50000),
    ('Island Kitchen', 'มะพร้าวน้ำหอม', 'Young coconut', 'pcs', 2500000, 10, 60),
    ('Island Kitchen', 'น้ำดื่ม 600 มล. (ขวด)', 'Bottled water 600 ml', 'pcs', 600000, 24, 120),
    ('Island Kitchen', 'น้ำดื่ม (ถัง 20 ลิตร)', 'Drinking water (20 l tank)', 'ml', 500, 20000, 100000),
    ('Island Kitchen', 'เบียร์ช้าง (ขวด)', 'Chang beer (bottle)', 'pcs', 4200000, 24, 120),
    -- Breeze Café (the first five already exist)
    ('Breeze Café', 'เมล็ดกาแฟ', 'Coffee beans', 'g', 55000, 1000, 6000),
    ('Breeze Café', 'นมสด', 'Fresh milk', 'ml', 6500, 3000, 24000),
    ('Breeze Café', 'ผงมัทฉะ', 'Matcha powder', 'g', 180000, 200, 1000),
    ('Breeze Café', 'ครัวซองต์ (แช่แข็ง)', 'Croissant (frozen)', 'pcs', 1800000, 10, 60),
    ('Breeze Café', 'น้ำเชื่อม', 'Sugar syrup', 'ml', 3000, 1000, 5000),
    ('Breeze Café', 'ผงชาไทย', 'Thai tea powder', 'g', 30000, 300, 2000),
    ('Breeze Café', 'นมข้นหวาน', 'Sweetened condensed milk', 'g', 6000, 1000, 5000),
    ('Breeze Café', 'นมจืดระเหย', 'Evaporated milk', 'ml', 5000, 1000, 5000),
    ('Breeze Café', 'น้ำแข็ง', 'Ice', 'g', 300, 10000, 50000),
    ('Breeze Café', 'ส้มสายน้ำผึ้ง', 'Fresh oranges', 'g', 4000, 3000, 15000),
    ('Breeze Café', 'บราวนี่ (ชิ้น)', 'Brownie (piece, from the bakery)', 'pcs', 2200000, 6, 36),
    ('Breeze Café', 'ขนมปังโฮลวีท (แผ่น)', 'Wholewheat bread (slice)', 'pcs', 400000, 20, 120),
    ('Breeze Café', 'แฮม', 'Ham', 'g', 35000, 300, 2000),
    ('Breeze Café', 'ชีสเชดดาร์', 'Cheddar cheese', 'g', 40000, 300, 1500),
    ('Breeze Café', 'ผักสลัด', 'Salad leaves', 'g', 8000, 300, 2000),
    ('Breeze Café', 'ถุงกาแฟ 250 ก.', 'Coffee bag 250 g', 'pcs', 800000, 10, 50)
  ) as t(store_name, th, en, unit, cost, low, qty) loop
    perform demo.ingredient(oa, r.store_name, r.th, r.en, r.unit, r.cost, r.low, r.qty);
  end loop;

  -- ── recipes: what ONE portion uses (store, dish, ingredient, quantity in g / ml / pcs) ──
  for r in select * from (values
    ('Island Kitchen', 'ผัดไทยกุ้งสด', 'เส้นจันท์', 100), ('Island Kitchen', 'ผัดไทยกุ้งสด', 'กุ้งสด', 60),
    ('Island Kitchen', 'ผัดไทยกุ้งสด', 'น้ำมันพืช', 15), ('Island Kitchen', 'ผัดไทยกุ้งสด', 'ไข่ไก่', 1),
    ('Island Kitchen', 'ผัดไทยกุ้งสด', 'ถั่วลิสงคั่ว', 15), ('Island Kitchen', 'ผัดไทยกุ้งสด', 'ผักสด', 40),
    ('Island Kitchen', 'ผัดไทยกุ้งสด', 'เครื่องปรุงรวม', 30),
    ('Island Kitchen', 'ข้าวกะเพราหมูสับ', 'ข้าวสาร', 200), ('Island Kitchen', 'ข้าวกะเพราหมูสับ', 'หมูสับ', 80),
    ('Island Kitchen', 'ข้าวกะเพราหมูสับ', 'น้ำมันพืช', 15), ('Island Kitchen', 'ข้าวกะเพราหมูสับ', 'ใบกะเพรา', 10),
    ('Island Kitchen', 'ข้าวกะเพราหมูสับ', 'ไข่ไก่', 1), ('Island Kitchen', 'ข้าวกะเพราหมูสับ', 'เครื่องปรุงรวม', 20),
    ('Island Kitchen', 'ต้มยำกุ้ง', 'กุ้งสด', 150), ('Island Kitchen', 'ต้มยำกุ้ง', 'เห็ดฟาง', 60),
    ('Island Kitchen', 'ต้มยำกุ้ง', 'สมุนไพรต้มยำ', 40), ('Island Kitchen', 'ต้มยำกุ้ง', 'น้ำพริกเผา', 20),
    ('Island Kitchen', 'ต้มยำกุ้ง', 'เครื่องปรุงรวม', 20),
    ('Island Kitchen', 'แกงเขียวหวานไก่', 'สะโพกไก่', 150), ('Island Kitchen', 'แกงเขียวหวานไก่', 'กะทิ', 200),
    ('Island Kitchen', 'แกงเขียวหวานไก่', 'พริกแกงเขียวหวาน', 30), ('Island Kitchen', 'แกงเขียวหวานไก่', 'ผักสด', 50),
    ('Island Kitchen', 'แกงเขียวหวานไก่', 'เครื่องปรุงรวม', 15), ('Island Kitchen', 'แกงเขียวหวานไก่', 'ข้าวสาร', 200),
    ('Island Kitchen', 'ปลาทอดราดซอสมะขาม', 'ปลากะพงทั้งตัว', 450), ('Island Kitchen', 'ปลาทอดราดซอสมะขาม', 'ซอสมะขาม', 80),
    ('Island Kitchen', 'ปลาทอดราดซอสมะขาม', 'น้ำมันพืช', 150), ('Island Kitchen', 'ปลาทอดราดซอสมะขาม', 'ผักสด', 40),
    ('Island Kitchen', 'ปอเปี๊ยะทอด', 'แผ่นปอเปี๊ยะ', 6), ('Island Kitchen', 'ปอเปี๊ยะทอด', 'วุ้นเส้น', 40),
    ('Island Kitchen', 'ปอเปี๊ยะทอด', 'หมูสับ', 60), ('Island Kitchen', 'ปอเปี๊ยะทอด', 'ผักสด', 60),
    ('Island Kitchen', 'ปอเปี๊ยะทอด', 'น้ำมันพืช', 100),
    ('Island Kitchen', 'ส้มตำไทย', 'มะละกอดิบ', 200), ('Island Kitchen', 'ส้มตำไทย', 'ผักสด', 60),
    ('Island Kitchen', 'ส้มตำไทย', 'ถั่วลิสงคั่ว', 20), ('Island Kitchen', 'ส้มตำไทย', 'เครื่องปรุงรวม', 30),
    ('Island Kitchen', 'ข้าวเหนียวมะม่วง', 'ข้าวเหนียว', 120), ('Island Kitchen', 'ข้าวเหนียวมะม่วง', 'มะม่วงน้ำดอกไม้', 250),
    ('Island Kitchen', 'ข้าวเหนียวมะม่วง', 'กะทิ', 80),
    ('Island Kitchen', 'ไอศกรีมกะทิ', 'ไอศกรีมกะทิ (ถัง)', 150), ('Island Kitchen', 'ไอศกรีมกะทิ', 'ถั่วลิสงคั่ว', 10),
    ('Island Kitchen', 'ชาเย็น', 'ผงชาไทย', 15), ('Island Kitchen', 'ชาเย็น', 'นมข้นหวาน', 40),
    ('Island Kitchen', 'ชาเย็น', 'นมจืดระเหย', 30), ('Island Kitchen', 'ชาเย็น', 'น้ำแข็ง', 250),
    ('Island Kitchen', 'น้ำมะพร้าว', 'มะพร้าวน้ำหอม', 1),
    ('Island Kitchen', 'น้ำดื่ม 600 มล.', 'น้ำดื่ม 600 มล. (ขวด)', 1),
    ('Island Kitchen', 'น้ำเปล่า', 'น้ำดื่ม (ถัง 20 ลิตร)', 300), ('Island Kitchen', 'น้ำเปล่า', 'น้ำแข็ง', 150),
    ('Island Kitchen', 'เบียร์ช้าง', 'เบียร์ช้าง (ขวด)', 1),

    ('Breeze Café', 'เอสเปรสโซ', 'เมล็ดกาแฟ', 18),
    ('Breeze Café', 'อเมริกาโน่', 'เมล็ดกาแฟ', 18),
    ('Breeze Café', 'ลาเต้', 'เมล็ดกาแฟ', 18), ('Breeze Café', 'ลาเต้', 'นมสด', 180),
    ('Breeze Café', 'คาปูชิโน่', 'เมล็ดกาแฟ', 18), ('Breeze Café', 'คาปูชิโน่', 'นมสด', 150),
    ('Breeze Café', 'ชาเขียวมัทฉะ', 'ผงมัทฉะ', 6), ('Breeze Café', 'ชาเขียวมัทฉะ', 'นมสด', 200),
    ('Breeze Café', 'ชาเขียวมัทฉะ', 'น้ำเชื่อม', 20),
    ('Breeze Café', 'ชาไทยเย็น', 'ผงชาไทย', 15), ('Breeze Café', 'ชาไทยเย็น', 'นมข้นหวาน', 40),
    ('Breeze Café', 'ชาไทยเย็น', 'นมจืดระเหย', 30), ('Breeze Café', 'ชาไทยเย็น', 'น้ำแข็ง', 250),
    ('Breeze Café', 'น้ำส้มคั้น', 'ส้มสายน้ำผึ้ง', 450), ('Breeze Café', 'น้ำส้มคั้น', 'น้ำแข็ง', 150),
    ('Breeze Café', 'บราวนี่', 'บราวนี่ (ชิ้น)', 1),
    ('Breeze Café', 'ครัวซองต์เนยสด', 'ครัวซองต์ (แช่แข็ง)', 1),
    ('Breeze Café', 'แซนด์วิชแฮมชีส', 'ขนมปังโฮลวีท (แผ่น)', 2), ('Breeze Café', 'แซนด์วิชแฮมชีส', 'แฮม', 40),
    ('Breeze Café', 'แซนด์วิชแฮมชีส', 'ชีสเชดดาร์', 25), ('Breeze Café', 'แซนด์วิชแฮมชีส', 'ผักสลัด', 30),
    ('Breeze Café', 'เมล็ดกาแฟคั่ว 250 ก.', 'เมล็ดกาแฟ', 250), ('Breeze Café', 'เมล็ดกาแฟคั่ว 250 ก.', 'ถุงกาแฟ 250 ก.', 1)
  ) as t(store_name, dish, ingredient, qty) loop
    perform demo.recipe(oa, r.store_name, r.dish, r.ingredient, r.qty);
  end loop;

  -- ── the second business (Palm Beach Co): only when the network step has made it ──
  perform set_config('demo.org_name', '[DEMO] Palm Beach Co', true);
  if demo.store('Palm Beach Café') is not null then
    for r in select * from (values
      ('ข้าวสาร', 'Rice', 'g', 3200, 3000, 20000),
      ('กุ้งสด', 'Fresh prawns', 'g', 28000, 1000, 5000),
      ('ไข่ไก่', 'Eggs', 'pcs', 450000, 20, 120),
      ('น้ำมันพืช', 'Vegetable oil', 'ml', 5000, 1000, 5000),
      ('ผักสด', 'Fresh vegetables', 'g', 6000, 1000, 5000),
      ('เครื่องปรุงรวม', 'Seasoning (fish sauce, sugar, sauces)', 'g', 8000, 500, 3000),
      ('ผงชาไทย', 'Thai tea powder', 'g', 30000, 300, 2000),
      ('นมข้นหวาน', 'Sweetened condensed milk', 'g', 6000, 1000, 5000),
      ('นมจืดระเหย', 'Evaporated milk', 'ml', 5000, 1000, 5000),
      ('น้ำแข็ง', 'Ice', 'g', 300, 10000, 40000),
      ('ผลไม้ตามฤดูกาล', 'Seasonal fruit', 'g', 5000, 2000, 10000)
    ) as t(th, en, unit, cost, low, qty) loop
      perform demo.ingredient(ob, 'Palm Beach Café', r.th, r.en, r.unit, r.cost, r.low, r.qty);
    end loop;
    for r in select * from (values
      ('ข้าวผัดกุ้ง', 'ข้าวสาร', 200), ('ข้าวผัดกุ้ง', 'กุ้งสด', 80), ('ข้าวผัดกุ้ง', 'ไข่ไก่', 1),
      ('ข้าวผัดกุ้ง', 'น้ำมันพืช', 20), ('ข้าวผัดกุ้ง', 'ผักสด', 30), ('ข้าวผัดกุ้ง', 'เครื่องปรุงรวม', 15),
      ('ชาไทยเย็น', 'ผงชาไทย', 15), ('ชาไทยเย็น', 'นมข้นหวาน', 40), ('ชาไทยเย็น', 'นมจืดระเหย', 30),
      ('ชาไทยเย็น', 'น้ำแข็ง', 250),
      ('ผลไม้รวม', 'ผลไม้ตามฤดูกาล', 300)
    ) as t(dish, ingredient, qty) loop
      perform demo.recipe(ob, 'Palm Beach Café', r.dish, r.ingredient, r.qty);
    end loop;
  end if;
  perform set_config('demo.org_name', '', true);
end $$;

-- what the menus look like now: dishes with a recipe / all dishes, per shop
select 'recipes: ' || string_agg(s.name || ' ' || (select count(distinct rl.menu_item_id) from public.recipe_lines rl where rl.store_id = s.id)
       || '/' || (select count(*) from public.menu_items mi where mi.store_id = s.id and mi.deleted_at is null), ', ' order by s.name)
from public.stores s
where s.name in ('Island Kitchen', 'Breeze Café', 'Palm Beach Café')
  and s.org_id in (select id from public.orgs where name in ('[DEMO] Island Group', '[DEMO] Palm Beach Co'));
