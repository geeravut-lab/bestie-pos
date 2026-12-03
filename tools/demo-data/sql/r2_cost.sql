-- COST LOTS, PREP ITEMS AND SETS (restaurant ops round 1, owner order 3 Dec; needs migrations 98 + 99 and the `recipes` step).
-- Gives the demo something to click on every new part of Stock:
--   * purchase PACKS with barcodes and goods in by pack × total paid → FIFO lots with expiry dates, a price rise on prawns
--     (+15 %, so the managers get the price-rise notice) and coffee beans (+5 %, below the alert level);
--   * YIELD tests (prawns: 65 % usable + 10 % heads reused for stock; green papaya 80 %);
--   * a PREP made to order (nam pla prik) and a PREP kept in batches (chicken stock) with one batch saved;
--   * a SET menu at each shop (Island Kitchen: lunch set with a choice of drink — options that stand for a dish;
--     Breeze Café: breakfast set), the shop's HIDDEN cost % and ENERGY per portion, a per-dish override for the fried fish,
--     and a seasoning item marked "hidden" (what the hidden-cost suggestion reads).
-- Everything is written AS the shop's owner through the app's own functions / tables (RLS and stock permissions apply).
-- Safe to run again: every receipt / batch has a fixed client id, and rows are added only when missing.

create or replace function demo.cid(p_key text) returns uuid language sql immutable as $$ select md5('demo-r2:' || p_key)::uuid $$;
create or replace function demo.sitem(p_store text, p_th text) returns uuid language sql stable as $$
  select id from public.stock_items where store_id = demo.store(p_store) and name ->> 'th' = p_th and deleted_at is null limit 1 $$;

-- a pack of a stock item (name, base units in one pack, barcode); nothing when it exists
create or replace function demo.pack(p_email text, p_store text, p_item text, p_name text, p_qty int, p_barcode text, p_supplier uuid)
returns uuid language plpgsql as $$
declare v_item uuid := demo.sitem(p_store, p_item); v uuid;
begin
  if v_item is null then raise notice 'skip pack % (no item % at %)', p_name, p_item, p_store; return null; end if;
  select id into v from public.stock_packs where item_id = v_item and name = p_name;
  if v is null then
    perform demo.run(p_email, format($q$insert into public.stock_packs (org_id, store_id, item_id, name, qty, barcode, supplier_id)
      values (%L, %L, %L, %L, %s, %L, %L)$q$, demo.org(), demo.store(p_store), v_item, p_name, p_qty, p_barcode, p_supplier));
    select id into v from public.stock_packs where item_id = v_item and name = p_name;
  end if;
  return v;
end $$;

-- goods in by pack: how many packs and the TOTAL paid (satang); the database works out the unit cost and makes the lot
create or replace function demo.receive(p_email text, p_key text, p_pack uuid, p_packs int, p_paid bigint, p_expires_days int, p_lot text)
returns void language plpgsql as $$
declare v_item uuid;
begin
  if p_pack is null then return; end if;
  select item_id into v_item from public.stock_packs where id = p_pack;
  perform demo.val(p_email, format($q$select public.receive_stock(jsonb_build_object('client_id', %L, 'item_id', %L, 'pack_id', %L,
    'packs', %s, 'paid', %s, 'expires_on', %L, 'lot_code', %L, 'note', 'demo goods in'))::text$q$,
    demo.cid(p_key), v_item, p_pack, p_packs, p_paid,
    case when p_expires_days is null then null else ((now() at time zone 'Asia/Bangkok')::date + p_expires_days)::text end, p_lot));
end $$;

-- a prep item (made to order = 'simple', kept in batches = 'batch'); nothing when it exists
create or replace function demo.prep(p_email text, p_store text, p_th text, p_en text, p_unit text, p_mode text, p_batch int)
returns uuid language plpgsql as $$
declare v uuid := demo.sitem(p_store, p_th);
begin
  if v is null then
    perform demo.run(p_email, format($q$insert into public.stock_items (org_id, store_id, name, unit, cost_per_1000, low_at, kind, prep_mode, batch_qty)
      values (%L, %L, jsonb_build_object('th', %L, 'en', %L), %L, 0, 0, 'prep', %L, %s)$q$,
      demo.org(), demo.store(p_store), p_th, p_en, p_unit, p_mode, p_batch));
    v := demo.sitem(p_store, p_th);
  end if;
  return v;
end $$;

create or replace function demo.prep_line(p_email text, p_store text, p_prep uuid, p_item text, p_qty int) returns void language plpgsql as $$
declare v_item uuid := demo.sitem(p_store, p_item);
begin
  if p_prep is null or v_item is null then raise notice 'skip prep line % at %', p_item, p_store; return; end if;
  if exists (select 1 from public.prep_lines where prep_item_id = p_prep and item_id = v_item) then return; end if;
  perform demo.run(p_email, format($q$insert into public.prep_lines (org_id, store_id, prep_item_id, item_id, quantity) values (%L, %L, %L, %L, %s)$q$,
    demo.org(), demo.store(p_store), p_prep, v_item, p_qty));
end $$;

-- a menu item in a category (by Thai name); nothing when it exists
create or replace function demo.dish(p_email text, p_store text, p_cat text, p_th text, p_en text, p_price int, p_groups uuid[])
returns uuid language plpgsql as $$
declare v uuid := demo.item(p_store, p_th); c uuid;
begin
  if v is null then
    select id into c from public.menu_categories where store_id = demo.store(p_store) and name ->> 'th' = p_cat and deleted_at is null limit 1;
    perform demo.run(p_email, format($q$insert into public.menu_items (org_id, store_id, category_id, name, prices, modifier_group_ids, sort)
      values (%L, %L, %L, jsonb_build_object('th', %L, 'en', %L), jsonb_build_object('base', %s), %L::uuid[], 50)$q$,
      demo.org(), demo.store(p_store), c, p_th, p_en, p_price, coalesce(p_groups, '{}'::uuid[])));
    v := demo.item(p_store, p_th);
  end if;
  return v;
end $$;

create or replace function demo.set_part(p_email text, p_store text, p_set uuid, p_part text, p_qty int) returns void language plpgsql as $$
declare v_part uuid := demo.item(p_store, p_part);
begin
  if p_set is null or v_part is null then raise notice 'skip set part % at %', p_part, p_store; return; end if;
  if exists (select 1 from public.menu_set_parts where set_item_id = p_set and part_item_id = v_part) then return; end if;
  perform demo.run(p_email, format($q$insert into public.menu_set_parts (org_id, store_id, set_item_id, part_item_id, quantity) values (%L, %L, %L, %L, %s)$q$,
    demo.org(), demo.store(p_store), p_set, v_part, p_qty));
end $$;

do $$
declare
  oa text := 'owner.demo@bestiedemo.example';
  ik text := 'Island Kitchen';
  bc text := 'Breeze Café';
  v_makro uuid; v_dairy uuid; pk uuid; v_prep uuid; v_soup uuid; v_group uuid; v_opt uuid; v_set uuid; v_item uuid;
begin
  perform set_config('demo.org_name', '', true); -- the demo group
  if demo.store(ik) is null or demo.store(bc) is null then
    raise notice 'cost step skipped: run setup first';
    return;
  end if;

  -- ── suppliers ──
  select id into v_makro from public.suppliers where store_id = demo.store(ik) and name = 'Makro Koh Phangan';
  select id into v_dairy from public.suppliers where store_id = demo.store(bc) and name = 'Phangan Fresh Dairy';
  if v_dairy is null then
    perform demo.run(oa, format($q$insert into public.suppliers (org_id, store_id, name, phone) values (%L, %L, 'Phangan Fresh Dairy', '077-000-222')$q$,
      demo.org(), demo.store(bc)));
    select id into v_dairy from public.suppliers where store_id = demo.store(bc) and name = 'Phangan Fresh Dairy';
  end if;

  -- ── packs and goods in (Island Kitchen) ──
  pk := demo.pack(oa, ik, 'กุ้งสด', 'ถุง 1 กก.', 1000, 'IK-PRAWN-1KG', v_makro);
  perform demo.receive(oa, 'ik-prawn-1', pk, 5, 140000, 2, 'MK-P1');      -- 280 / kg, as before
  perform demo.receive(oa, 'ik-prawn-2', pk, 5, 161000, 3, 'MK-P2');      -- 322 / kg: +15 % → price-rise notice
  pk := demo.pack(oa, ik, 'ข้าวสาร', 'กระสอบ 5 กก.', 5000, 'IK-RICE-5KG', v_makro);
  perform demo.receive(oa, 'ik-rice-1', pk, 2, 34000, 365, null);         -- 34 / kg (+6 %, below the alert level)
  pk := demo.pack(oa, ik, 'น้ำมันพืช', 'ขวด 1 ลิตร', 1000, 'IK-OIL-1L', v_makro);
  perform demo.receive(oa, 'ik-oil-1', pk, 6, 30000, 365, null);
  pk := demo.pack(oa, ik, 'ไข่ไก่', 'แผง 30 ฟอง', 30, 'IK-EGG-30', v_makro);
  perform demo.receive(oa, 'ik-egg-1', pk, 4, 54000, 14, null);
  pk := demo.pack(oa, ik, 'กะทิ', 'กล่อง 1 ลิตร', 1000, 'IK-COCO-1L', v_makro);
  perform demo.receive(oa, 'ik-coco-1', pk, 6, 42000, 60, null);
  pk := demo.pack(oa, ik, 'เบียร์ช้าง (ขวด)', 'ลัง 12 ขวด', 12, 'IK-CHANG-12', v_makro);
  perform demo.receive(oa, 'ik-chang-1', pk, 2, 100800, 180, null);

  -- ── packs and goods in (Breeze Café) ──
  pk := demo.pack(oa, bc, 'นมสด', 'ขวด 2 ลิตร', 2000, 'BC-MILK-2L', v_dairy);
  perform demo.receive(oa, 'bc-milk-1', pk, 6, 78000, 5, 'D-0412');
  perform demo.receive(oa, 'bc-milk-2', pk, 4, 52000, 9, 'D-0416');
  pk := demo.pack(oa, bc, 'เมล็ดกาแฟ', 'ถุง 1 กก.', 1000, 'BC-BEAN-1KG', null);
  perform demo.receive(oa, 'bc-bean-1', pk, 3, 165000, 120, null);       -- 550 / kg
  perform demo.receive(oa, 'bc-bean-2', pk, 2, 115500, 120, null);       -- 577.50 / kg (+5 %)

  -- ── yield tests: what is left to cook with after cleaning ──
  v_item := demo.sitem(ik, 'กุ้งสด');
  if v_item is not null and not exists (select 1 from public.stock_yield_tests where item_id = v_item) then
    perform demo.val(oa, format($q$select public.record_yield_test(jsonb_build_object('item_id', %L, 'before', 1000, 'usable', 650, 'reuse', 100,
      'note', 'peeled; heads and shells go into the stock'))::text$q$, v_item));
  end if;
  v_item := demo.sitem(ik, 'มะละกอดิบ');
  if v_item is not null and not exists (select 1 from public.stock_yield_tests where item_id = v_item) then
    perform demo.val(oa, format($q$select public.record_yield_test(jsonb_build_object('item_id', %L, 'before', 1000, 'usable', 800,
      'note', 'peeled and seeded'))::text$q$, v_item));
  end if;

  -- ── raw items for the preps, and seasoning nobody weighs (marked hidden) ──
  perform demo.ingredient(oa, ik, 'น้ำปลา', 'Fish sauce', 'ml', 6000, 1000, 5000);
  perform demo.ingredient(oa, ik, 'พริกขี้หนู', 'Bird''s eye chilli', 'g', 12000, 200, 1000);
  perform demo.ingredient(oa, ik, 'มะนาว', 'Lime', 'g', 5000, 500, 3000);
  perform demo.ingredient(oa, ik, 'โครงไก่', 'Chicken bones', 'g', 3000, 2000, 10000);
  perform demo.ingredient(oa, ik, 'ผงปรุง น้ำตาล เกลือ (ไม่ชั่ง)', 'Salt, sugar, seasoning powder (not weighed)', 'g', 6000, 500, 3000);
  perform demo.run(oa, format($q$update public.stock_items set hidden = true where id = %L and not hidden$q$,
    demo.sitem(ik, 'ผงปรุง น้ำตาล เกลือ (ไม่ชั่ง)')));

  -- ── prep made to order: nam pla prik (500 ml a batch); a sale takes its ingredients ──
  v_prep := demo.prep(oa, ik, 'พริกน้ำปลา', 'Nam pla prik (chilli fish sauce)', 'ml', 'simple', 500);
  perform demo.prep_line(oa, ik, v_prep, 'น้ำปลา', 400);
  perform demo.prep_line(oa, ik, v_prep, 'พริกขี้หนู', 40);
  perform demo.prep_line(oa, ik, v_prep, 'มะนาว', 150);
  perform demo.recipe(oa, ik, 'ข้าวกะเพราหมูสับ', 'พริกน้ำปลา', 15);
  perform demo.recipe(oa, ik, 'ผัดไทยกุ้งสด', 'พริกน้ำปลา', 10);

  -- ── prep kept in batches: chicken stock (5 litres a batch), one batch run of 2 batches that made 9.5 l ──
  v_soup := demo.prep(oa, ik, 'น้ำซุปไก่ (ต้มเอง)', 'Chicken stock (house-made)', 'ml', 'batch', 5000);
  perform demo.prep_line(oa, ik, v_soup, 'โครงไก่', 2000);
  perform demo.prep_line(oa, ik, v_soup, 'ผักสด', 500);
  perform demo.prep_line(oa, ik, v_soup, 'สมุนไพรต้มยำ', 50);
  perform demo.recipe(oa, ik, 'ต้มยำกุ้ง', 'น้ำซุปไก่ (ต้มเอง)', 300);
  perform demo.val(oa, format($q$select public.produce_prep(jsonb_build_object('client_id', %L, 'item_id', %L, 'batches', 2, 'made', 9500,
    'expires_on', %L, 'note', 'morning batch'))::text$q$,
    demo.cid('ik-soup-1'), v_soup, ((now() at time zone 'Asia/Bangkok')::date + 3)::text));

  -- ── set menu with a choice of drink: each choice stands for a dish (its recipe is used) ──
  select id into v_group from public.modifier_groups where store_id = demo.store(ik) and name ->> 'th' = 'เครื่องดื่มในชุด' and deleted_at is null;
  if v_group is null then
    perform demo.run(oa, format($q$insert into public.modifier_groups (org_id, store_id, name, min_select, max_select, sort)
      values (%L, %L, '{"th":"เครื่องดื่มในชุด","en":"Drink in the set"}', 1, 1, 10)$q$, demo.org(), demo.store(ik)));
    select id into v_group from public.modifier_groups where store_id = demo.store(ik) and name ->> 'th' = 'เครื่องดื่มในชุด' and deleted_at is null;
    perform demo.run(oa, format($q$insert into public.modifier_options (org_id, store_id, group_id, name, price_delta, sort) values
      (%L, %L, %L, '{"th":"ชาเย็น","en":"Thai iced tea"}', 0, 1),
      (%L, %L, %L, '{"th":"น้ำมะพร้าว","en":"Young coconut"}', 2000, 2)$q$,
      demo.org(), demo.store(ik), v_group, demo.org(), demo.store(ik), v_group));
  end if;
  for v_opt, v_item in
    select o.id, demo.item(ik, o.name ->> 'th') from public.modifier_options o where o.group_id = v_group and o.deleted_at is null
  loop
    if v_item is not null and not exists (select 1 from public.modifier_option_dishes where option_id = v_opt) then
      perform demo.run(oa, format($q$insert into public.modifier_option_dishes (option_id, org_id, store_id, menu_item_id) values (%L, %L, %L, %L)$q$,
        v_opt, demo.org(), demo.store(ik), v_item));
    end if;
  end loop;
  v_set := demo.dish(oa, ik, 'จานหลัก', 'ชุดกลางวัน กะเพรา + เครื่องดื่ม', 'Lunch set: krapao + a drink', 15900, array[v_group]);
  perform demo.set_part(oa, ik, v_set, 'ข้าวกะเพราหมูสับ', 1);

  v_set := demo.dish(oa, bc, 'เบเกอรี่', 'ชุดเช้า ลาเต้ + ครัวซองต์', 'Breakfast set: latte + croissant', 13900, null);
  perform demo.set_part(oa, bc, v_set, 'ลาเต้', 1);
  perform demo.set_part(oa, bc, v_set, 'ครัวซองต์เนยสด', 1);

  -- ── hidden cost % and energy per portion (shop), and the fried fish's own figures (more oil, the fryer) ──
  if not exists (select 1 from public.store_cost_settings where store_id = demo.store(ik)) then
    perform demo.run(oa, format($q$insert into public.store_cost_settings (store_id, org_id, hidden_bps, energy_per_portion) values (%L, %L, 300, 400)$q$,
      demo.store(ik), demo.org()));
  end if;
  if not exists (select 1 from public.store_cost_settings where store_id = demo.store(bc)) then
    perform demo.run(oa, format($q$insert into public.store_cost_settings (store_id, org_id, hidden_bps, energy_per_portion) values (%L, %L, 200, 150)$q$,
      demo.store(bc), demo.org()));
  end if;
  v_item := demo.item(ik, 'ปลาทอดราดซอสมะขาม');
  if v_item is not null and not exists (select 1 from public.menu_item_costs where menu_item_id = v_item) then
    perform demo.run(oa, format($q$insert into public.menu_item_costs (menu_item_id, org_id, store_id, hidden_bps, energy_cost) values (%L, %L, %L, 600, 800)$q$,
      v_item, demo.org(), demo.store(ik)));
  end if;
end $$;

-- what was made: lots, packs, preps, sets per shop
select 'cost: ' || string_agg(s.name || ' lots ' || (select count(*) from public.stock_lots l where l.store_id = s.id)
       || ', packs ' || (select count(*) from public.stock_packs p where p.store_id = s.id)
       || ', preps ' || (select count(*) from public.stock_items i where i.store_id = s.id and i.kind = 'prep')
       || ', set parts ' || (select count(*) from public.menu_set_parts sp where sp.store_id = s.id)
       || ', yield tests ' || (select count(*) from public.stock_yield_tests y where y.store_id = s.id), '; ' order by s.name)
from public.stores s
where s.name in ('Island Kitchen', 'Breeze Café') and s.org_id = (select id from public.orgs where name = '[DEMO] Island Group');
