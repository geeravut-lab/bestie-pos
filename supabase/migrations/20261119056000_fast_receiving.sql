-- Restaurant ops round 2c (item 9 of the team's list): goods in fast and right.
--  * SHORT CODES on stock items ("PRW", "RICE5") so a receiver types three letters instead of hunting a list.
--  * SCALE BARCODES: a supplier whose scale prints EAN-13 labels with the weight (or price) inside has its layout stored as data
--    (prefix, how many digits are the item number, weight or price, decimals); an item carries the scale's item number (PLU).
--    GS1-128 labels (GTIN, lot, expiry, net weight) are read by the screen from the pack / item barcode; nothing is stored for them.
--  * A RECEIVING BATCH (`stock_receipts`): many lines received at once from one supplier, numbered GR-000001, with an optional photo
--    of the delivery note or the market receipt (JPEG / PNG / WebP up to 400 KB, kept 13 months as the purchase proof). Every line
--    is an ordinary goods in through receive_stock (packs, total paid, expiry, lot) linked to the batch.
--  * TEMPLATES for a regular run (the morning market list): a supplier and the items, so the form starts filled in.
-- The AI delivery-note reading (task `delivery_note`) only drafts lines for the person to tick; it is a server function, nothing here.

alter table public.stock_items
  add column short_code text check (short_code is null or short_code ~ '^[0-9A-Za-z]{2,12}$'),
  add column scale_plu text check (scale_plu is null or scale_plu ~ '^[0-9]{1,6}$');
create unique index stock_items_short_code_uidx on public.stock_items (store_id, lower(short_code)) where short_code is not null and deleted_at is null;
create unique index stock_items_scale_plu_uidx on public.stock_items (store_id, scale_plu) where scale_plu is not null and deleted_at is null;

-- { prefix: '2' to '29' (1–2 digits), item_digits: 4–6, value: 'weight' | 'price', value_digits: 4–6, decimals: 0–3 } — digits add up to 12
create or replace function public.scale_layout_ok(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and coalesce(p ->> 'prefix', '') ~ '^2[0-9]?$'
    and coalesce(p ->> 'item_digits', '') ~ '^[4-6]$'
    and coalesce(p ->> 'value', '') in ('weight', 'price')
    and coalesce(p ->> 'value_digits', '') ~ '^[4-6]$'
    and coalesce(p ->> 'decimals', '') ~ '^[0-3]$'
    and length(p ->> 'prefix') + (p ->> 'item_digits')::int + (p ->> 'value_digits')::int = 12
    and (select count(*) from jsonb_object_keys(p)) = 5)
$$;
grant execute on function public.scale_layout_ok(jsonb) to authenticated, service_role;
alter table public.suppliers add column scale_layout jsonb check (public.scale_layout_ok(scale_layout));

-- ── receiving batches ───────────────────────────────────────────────────────────
alter table public.service_doc_counters drop constraint service_doc_counters_kind_check;
alter table public.service_doc_counters add constraint service_doc_counters_kind_check check (kind in ('DP', 'NF', 'TI', 'RQ', 'GR'));

create table public.stock_receipts (
  id           uuid primary key,
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  supplier_id  uuid references public.suppliers (id) on delete set null,
  number       text not null,
  lines        integer not null default 0,
  paid         bigint not null default 0,
  note         text check (note is null or length(note) <= 200),
  has_photo    boolean not null default false,
  ai_drafted   boolean not null default false,     -- the lines started as an AI reading of the photo (a person ticked them)
  created_by   uuid references public.staff (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (store_id, number)
);
create index stock_receipts_store_idx on public.stock_receipts (store_id, created_at desc);
alter table public.stock_receipts enable row level security;
create policy stock_receipts_read on public.stock_receipts for select to authenticated using (public.can_view_stock(store_id));
revoke all on public.stock_receipts from anon, authenticated;
grant select on public.stock_receipts to authenticated;
create trigger stock_receipts_frozen before update or delete on public.stock_receipts for each row execute function public.stock_header_frozen();

-- the photo itself: no grant, read through a function, erased after 13 months
create table public.stock_receipt_photos (
  receipt_id  uuid primary key references public.stock_receipts (id) on delete cascade,
  store_id    uuid not null references public.stores (id) on delete cascade,
  mime        text not null check (mime in ('image/jpeg', 'image/png', 'image/webp')),
  data        bytea not null check (octet_length(data) between 100 and 409600),
  expires_at  timestamptz not null default now() + interval '13 months'
);
alter table public.stock_receipt_photos enable row level security;
revoke all on public.stock_receipt_photos from anon, authenticated;

alter table public.stock_moves add column receipt_id uuid references public.stock_receipts (id);

-- receive_stock (migration 98) learns the batch it belongs to; patched in place so every rule of goods in stays one function
do $mig$
declare src text; dst text;
begin
  select pg_get_functiondef('public.receive_stock(jsonb)'::regprocedure) into src;
  dst := replace(src, 'pack_id, pack_count, expires_on, lot_code, supplier_id)', 'pack_id, pack_count, expires_on, lot_code, supplier_id, receipt_id)');
  dst := replace(dst, 'pk.id, v_packs, v_exp, left(nullif(btrim(coalesce(p ->> ''lot_code'', '''')), ''''), 40), v_sup);',
                      'pk.id, v_packs, v_exp, left(nullif(btrim(coalesce(p ->> ''lot_code'', '''')), ''''), 40), v_sup, nullif(p ->> ''receipt_id'', '''')::uuid);');
  if dst = src or position('v_sup, nullif(p ->> ''receipt_id''' in dst) = 0 or position('supplier_id, receipt_id)' in dst) = 0 then
    raise exception 'migration 101: receive_stock not changed';
  end if;
  execute dst;
end $mig$;

-- p = { client_id, store_id, supplier_id?, note?, ai_drafted?, photo? { mime, data (base64) },
--       lines: [{ item_id, pack_id? + packs? | quantity?, paid, expires_on?, lot_code? }] } → { id, number, lines, paid }   (stock.manage)
-- One transaction: the batch, its photo and one goods in per line (receive_stock: cost per 1,000 from the total paid, FIFO lot,
-- price-rise alert). The same client_id again returns the first answer.
create or replace function public.receive_batch(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s public.stores%rowtype;
  v_id uuid := coalesce(nullif(p ->> 'client_id', '')::uuid, gen_random_uuid());
  v_no text;
  v_staff uuid;
  v_sup uuid;
  ln jsonb;
  v_n integer := 0;
  v_paid bigint := 0;
  v_photo bytea;
  v_mime text;
begin
  if exists (select 1 from public.stock_receipts where id = v_id) then
    return (select jsonb_build_object('id', r.id, 'number', r.number, 'lines', r.lines, 'paid', r.paid) from public.stock_receipts r where r.id = v_id);
  end if;
  select * into s from public.stores where id = (p ->> 'store_id')::uuid and deleted_at is null;
  if not found or not public.can_manage_stock(s.id) then raise exception 'goods in needs stock.manage in this shop' using errcode = '42501'; end if;
  if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') = 0 or jsonb_array_length(p -> 'lines') > 200 then
    raise exception 'a delivery has 1 to 200 lines' using errcode = '22023';
  end if;
  if nullif(p ->> 'supplier_id', '') is not null then
    select id into v_sup from public.suppliers where id = (p ->> 'supplier_id')::uuid and store_id = s.id;
    if v_sup is null then raise exception 'a supplier of another shop' using errcode = '22023'; end if;
  end if;
  if jsonb_typeof(p -> 'photo') = 'object' then
    v_mime := p -> 'photo' ->> 'mime';
    begin
      v_photo := decode(p -> 'photo' ->> 'data', 'base64');
    exception when others then
      raise exception 'the photo is not readable' using errcode = '22023';
    end;
    if v_mime not in ('image/jpeg', 'image/png', 'image/webp') or octet_length(v_photo) not between 100 and 409600
       or not (   (v_mime = 'image/jpeg' and substring(v_photo from 1 for 3) = '\xffd8ff'::bytea)
               or (v_mime = 'image/png' and substring(v_photo from 1 for 8) = '\x89504e470d0a1a0a'::bytea)
               or (v_mime = 'image/webp' and substring(v_photo from 1 for 4) = '\x52494646'::bytea and substring(v_photo from 9 for 4) = '\x57454250'::bytea)) then
      raise exception 'a JPEG, PNG or WebP photo up to 400 KB' using errcode = '22023';
    end if;
  end if;
  select st.id into v_staff from public.staff st where st.org_id = s.org_id and st.user_id = auth.uid() and st.active limit 1;
  v_no := public.next_service_doc(s.id, 'GR');
  insert into public.stock_receipts (id, org_id, store_id, supplier_id, number, note, has_photo, ai_drafted, created_by)
  values (v_id, s.org_id, s.id, v_sup, v_no, left(nullif(btrim(coalesce(p ->> 'note', '')), ''), 200), v_photo is not null,
          coalesce((p ->> 'ai_drafted')::boolean, false), v_staff);
  if v_photo is not null then
    insert into public.stock_receipt_photos (receipt_id, store_id, mime, data) values (v_id, s.id, v_mime, v_photo);
  end if;
  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    if not exists (select 1 from public.stock_items where id = (ln ->> 'item_id')::uuid and store_id = s.id and deleted_at is null) then
      raise exception 'an item of another shop' using errcode = '22023';
    end if;
    perform public.receive_stock(ln - 'client_id' || jsonb_build_object('receipt_id', v_id)
                                 || case when v_sup is not null and nullif(ln ->> 'supplier_id', '') is null then jsonb_build_object('supplier_id', v_sup) else '{}'::jsonb end);
    v_n := v_n + 1;
    v_paid := v_paid + (ln ->> 'paid')::bigint;
  end loop;
  perform set_config('bestie.history', 'on', true);
  update public.stock_receipts set lines = v_n, paid = v_paid where id = v_id;
  perform set_config('bestie.history', '', true);
  return jsonb_build_object('id', v_id, 'number', v_no, 'lines', v_n, 'paid', v_paid);
end $$;
revoke all on function public.receive_batch(jsonb) from public, anon;
grant execute on function public.receive_batch(jsonb) to authenticated, service_role;

-- the delivery-note photo of a batch, for people who may see stock → { mime, data (base64) } or null
create or replace function public.stock_receipt_photo(p_receipt uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare ph public.stock_receipt_photos%rowtype;
begin
  select * into ph from public.stock_receipt_photos where receipt_id = p_receipt and expires_at > now();
  if not found then return null; end if;
  if not public.can_view_stock(ph.store_id) then raise exception 'stock.view needed in this shop' using errcode = '42501'; end if;
  return jsonb_build_object('mime', ph.mime, 'data', encode(ph.data, 'base64'));
end $$;
revoke all on function public.stock_receipt_photo(uuid) from public, anon;
grant execute on function public.stock_receipt_photo(uuid) to authenticated, service_role;

-- hourly tidy: photos past their 13 months are erased (the batch and its goods-in lines stay)
create or replace function public.stock_receipt_photos_cleanup() returns integer
language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  delete from public.stock_receipt_photos where expires_at <= now();
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.stock_receipt_photos_cleanup() from public, anon, authenticated;
grant execute on function public.stock_receipt_photos_cleanup() to service_role;

-- ── templates for a regular run ─────────────────────────────────────────────────
create table public.stock_receive_templates (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.orgs (id) on delete cascade,
  store_id     uuid not null references public.stores (id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 60),
  supplier_id  uuid references public.suppliers (id) on delete set null,
  item_ids     uuid[] not null default '{}' check (cardinality(item_ids) <= 100),
  created_at   timestamptz not null default now()
);
create index stock_receive_templates_store_idx on public.stock_receive_templates (store_id);
alter table public.stock_receive_templates enable row level security;
create policy stock_receive_templates_read on public.stock_receive_templates for select to authenticated using (public.can_view_stock(store_id));
create policy stock_receive_templates_write on public.stock_receive_templates for all to authenticated
  using (public.can_manage_stock(store_id)) with check (public.can_manage_stock(store_id));
revoke all on public.stock_receive_templates from anon, authenticated;
grant select, insert, update, delete on public.stock_receive_templates to authenticated;
