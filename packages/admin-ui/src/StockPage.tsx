import { useEffect, useRef, useState } from 'react';
import {
  costedItems,
  dishCost,
  isSimplePrep,
  lotsOnHand,
  parsePrepLines,
  parseSetParts,
  setCost,
  withHidden,
  normalizeBarcode,
  parseStockLots,
  parseStockPacks,
  stockValue,
  formatPctX10,
  formatTHB,
  lowStockOrders,
  needsReorder,
  parseSupplierPrices,
  inputUnitsFor,
  isLow,
  localizedName,
  margin,
  parseQty,
  parseRecipeLines,
  parseStockItems,
  priceBeforeVat,
  priceInputValue,
  splitQty,
  STOCK_UNITS,
  WASTE_REASONS,
} from '@bestie/core';
import type {
  InputUnit,
  PrepLine,
  SetPart,
  StockItem,
  StockLot,
  StockPack,
  StockUnit,
} from '@bestie/core';
import { errorText, fmt, useI18n } from '@bestie/i18n';
import type { ErrorKey } from '@bestie/i18n';
import { AsyncButton, Spinner, useBackLayer, ScanButton } from '@bestie/ui';
import { lookupBarcode } from './aiApi';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import { CountSheet } from './CountSheet';
import { RecipeImport } from './RecipeImport';
import { StockImport } from './StockImport';
import { bpsToPct, pctToBps, ReceiveForm, StockItemDetail } from './StockLots';
import {
  DishCostOverride,
  OilHelper,
  RecipeDraftPanel,
  SetPartsEditor,
  ShopCostSettings,
} from './StockRecipeExtras';
import { OptionsTab } from './StockOptions';
import { QueuedReceipts, ReceiveBatch } from './ReceiveBatch';
import { cachedRead } from '@bestie/offline';
import { CountsTab, ExpiryTab, ItemOpsSettings, PlacesTab, ReportsTab } from './StockOps';
import { draftsFromReorder, OrdersTab, SuppliersTab } from './StockPurchasing';
import type { PoDraft } from './StockPurchasing';
import { TransfersTab } from './StockTransfers';
import { fromCost1000, toCost1000, tx } from './stockInput';
import { useRemote } from './useRemote';

type Tab =
  | 'items'
  | 'recipes'
  | 'places'
  | 'counts'
  | 'expiry'
  | 'reports'
  | 'suppliers'
  | 'orders'
  | 'transfers'
  | 'options'
  | 'history';
type MenuRow = { id: string; name: { th: string; en?: string }; prices: { base?: number } };
type Move = {
  id: string;
  item_id: string;
  kind: string;
  qty_delta: number;
  note: string | null;
  created_at: string;
};
type Loaded = {
  items: StockItem[];
  recipes: ReturnType<typeof parseRecipeLines>;
  menu: MenuRow[];
  moves: Move[];
  packs: StockPack[];
  /** open lots of the shop (what is on the shelf, oldest first) */
  lots: StockLot[];
  /** the items with their cost = what the lots on hand cost (FIFO), the latest price when the shelf is empty */
  costed: StockItem[];
  prepLines: PrepLine[];
  setParts: SetPart[];
  /** the shop's hidden-cost % and energy per portion */
  costs: { hiddenBps: number; energy: number };
  /** per dish: its own hidden % / energy (null = the shop's) */
  dishCosts: Record<string, { hiddenBps: number | null; energy: number | null }>;
  shop: string;
  vat: { vatBps: number; inclusive: boolean };
};
const KINDS = ['receive', 'waste', 'adjust', 'count'] as const;

/** Stock on hand, goods in / waste / counts, recipes with cost and margin. Needs menu.edit (or report.view to look). */
export function StockPage({ ctx }: { ctx: PageContext }) {
  const { t, lang } = useI18n();
  const locale = lang === 'th' ? ('th-TH' as const) : ('en-GB' as const);
  const money = (n: number) => formatTHB(n, locale);
  const storeId = ctx.storeId ?? ctx.homeStoreId ?? null;
  const canEdit = ctx.isOwner || ctx.permissions.includes('stock.manage');
  const canSee = canEdit || ctx.permissions.includes('stock.view');
  const [tab, setTab] = useState<Tab>('items');
  const [openDish, setOpenDish] = useState('');
  // a recipe opened from an item's "used in N dishes": Back (or the button above the recipe) returns to that item's
  // details with the list of dishes, so the next dish is one tap away (owner report 4 Dec 2026)
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [reopen, setReopen] = useState<string | null>(null);
  const backToUsedIn = () => {
    setReopen(returnTo);
    setReturnTo(null);
    setTab('items');
  };
  useBackLayer(tab === 'recipes' && returnTo !== null, backToUsedIn);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // low stock → pre-filled purchase-order drafts, shown one after another on the Orders tab (nothing saved until saved)
  const [poDrafts, setPoDrafts] = useState<{ key: number; drafts: PoDraft[] } | null>(null);
  // network first, the last good copy without signal (goods in can be typed offline and waits in the outbox)
  const data = useRemote<Loaded>(
    async () => {
      if (!storeId) throw new Error('shop');
      const load = async (): Promise<Loaded> => {
        const [items, recipes, menu, moves, store, packs, lots, preps, parts, shopCost, dishCost_] =
          await Promise.all([
            ctx.client
              .from('stock_items')
              .select('*')
              .eq('store_id', storeId)
              .is('deleted_at', null)
              .order('created_at'),
            ctx.client
              .from('recipe_lines')
              .select('menu_item_id, item_id, quantity, yield_bps')
              .eq('store_id', storeId),
            ctx.client
              .from('menu_items')
              .select('id, name, prices')
              .eq('store_id', storeId)
              .is('deleted_at', null)
              .order('sort'),
            ctx.client
              .from('stock_moves')
              .select('id, item_id, kind, qty_delta, note, created_at')
              .eq('store_id', storeId)
              .order('created_at', { ascending: false })
              .limit(60),
            ctx.client
              .from('stores')
              .select('name, vat_registered, vat_bps, price_mode')
              .eq('id', storeId)
              .maybeSingle(),
            ctx.client.from('stock_packs').select('*').eq('store_id', storeId).order('created_at'),
            ctx.client
              .from('stock_lots')
              .select('*')
              .eq('store_id', storeId)
              .is('place_id', null)
              .gt('qty_left', 0)
              .order('received_at'),
            ctx.client.from('prep_lines').select('*').eq('store_id', storeId),
            ctx.client.from('menu_set_parts').select('*').eq('store_id', storeId),
            ctx.client
              .from('store_cost_settings')
              .select('*')
              .eq('store_id', storeId)
              .maybeSingle(),
            ctx.client.from('menu_item_costs').select('*').eq('store_id', storeId),
          ]);
        if (items.error || recipes.error || menu.error || moves.error) throw new Error('load');
        const st = (store.data ?? {}) as {
          name?: string;
          vat_registered?: boolean;
          vat_bps?: number;
          price_mode?: string;
        };
        const parsed = parseStockItems(items.data);
        // packs / lots arrive with migration 98: a database without it still shows the page
        const openLots = lots.error ? [] : parseStockLots(lots.data);
        // prep items, sets and cost settings arrive with migration 99: a database without it still shows the page
        const prepLines = preps.error ? [] : parsePrepLines(preps.data);
        const costed = costedItems(parsed, openLots, prepLines);
        const sc = (shopCost.error ? null : shopCost.data) as {
          hidden_bps?: number;
          energy_per_portion?: number;
        } | null;
        const dishCosts: Loaded['dishCosts'] = {};
        for (const r of (dishCost_.error ? [] : (dishCost_.data ?? [])) as {
          menu_item_id: string;
          hidden_bps: number | null;
          energy_cost: number | null;
        }[])
          dishCosts[r.menu_item_id] = { hiddenBps: r.hidden_bps, energy: r.energy_cost };
        return {
          items: parsed,
          packs: packs.error ? [] : parseStockPacks(packs.data),
          lots: openLots,
          costed,
          prepLines,
          setParts: parts.error ? [] : parseSetParts(parts.data),
          costs: { hiddenBps: sc?.hidden_bps ?? 0, energy: sc?.energy_per_portion ?? 0 },
          dishCosts,
          recipes: parseRecipeLines(recipes.data),
          menu: (menu.data ?? []) as MenuRow[],
          moves: (moves.data ?? []) as Move[],
          shop: String(st.name ?? ''),
          vat: {
            vatBps: st.vat_registered ? (st.vat_bps ?? 0) : 0,
            inclusive: st.price_mode !== 'exclusive',
          },
        };
      };
      return (await cachedRead(`stock:${storeId}`, load)).data;
    },
    `${storeId ?? ''}`,
  );

  if (!canSee)
    return (
      <div className="admin-page">
        <Notice kind="error">{errorText('err_forbidden', t)}</Notice>
      </div>
    );
  const d = data.data;
  const fail = (code?: string) => setError(code === '42501' ? 'err_forbidden' : 'err_save_failed');
  const done = () => {
    setError(null);
    setNote(t.stockSaved);
    data.reload();
  };
  const nameOf = (id: string) => {
    const it = d?.items.find((i) => i.id === id);
    return it ? localizedName(it.name, lang) : '—';
  };
  // group the low items by their usual supplier (the latest delivery; without signal the drafts simply have no supplier)
  const makeReorder = async () => {
    if (!d || !storeId) return;
    let prices: ReturnType<typeof parseSupplierPrices> = [];
    try {
      const r = await ctx.client.rpc('supplier_prices', { p: { store_id: storeId } });
      if (!r.error) prices = parseSupplierPrices(r.data);
    } catch {
      /* offline: one draft for the person to pick a supplier */
    }
    const groups = lowStockOrders(d.items, d.packs, prices);
    if (groups.length === 0) {
      setNote(t.stockReorderNone);
      return;
    }
    setError(null);
    setNote(null);
    setPoDrafts({ key: Date.now(), drafts: draftsFromReorder(groups, d.items) });
    setReturnTo(null);
    setReopen(null);
    setTab('orders');
  };

  return (
    <div className="admin-page">
      <h1>{t.stockTitle}</h1>
      <div className="actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/stock/insights')}
        >
          {t.siTitle}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => ctx.navigate('/supplier-prices')}
        >
          {t.vpLink}
        </button>
        {ctx.isModuleOn?.('fridge.log') !== false ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => ctx.navigate('/fridges')}
          >
            {t.frLink}
          </button>
        ) : null}
        {ctx.isModuleOn?.('food.safety') !== false ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => ctx.navigate('/food-safety')}
          >
            {t.fsLink}
          </button>
        ) : null}
        {ctx.isModuleOn?.('equipment.maint') !== false ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => ctx.navigate('/equipment')}
          >
            {t.eqLink}
          </button>
        ) : null}
      </div>
      <Notice kind="info">{t.stockIntro}</Notice>
      {error ? <Notice kind="error">{errorText(error, t)}</Notice> : null}
      {note ? <Notice kind="success">{note}</Notice> : null}
      <div className="tabs" role="tablist">
        {(
          [
            'items',
            'recipes',
            'places',
            'counts',
            'expiry',
            'reports',
            'suppliers',
            'orders',
            'transfers',
            'options',
            'history',
          ] as const
        ).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === k}
            onClick={() => {
              setReturnTo(null);
              setReopen(null);
              setPoDrafts(null);
              setTab(k);
            }}
          >
            {tx(t, `stockTab_${k}`)}
          </button>
        ))}
      </div>
      {data.status === 'loading' ? (
        <p className="sso-working" role="status">
          <Spinner /> {t.loading}
        </p>
      ) : null}
      {data.status === 'error' ? <Notice kind="error">{t.err_load_failed}</Notice> : null}
      {d && tab === 'items' ? (
        <ItemsTab
          initialDetail={reopen}
          onOpenDish={(id, from) => {
            setOpenDish(id);
            setReturnTo(from);
            setReopen(null);
            setTab('recipes');
          }}
          ctx={ctx}
          d={d}
          storeId={storeId!}
          canEdit={canEdit}
          money={money}
          fail={fail}
          done={done}
          onReorder={makeReorder}
        />
      ) : null}
      {d && tab === 'recipes' && returnTo ? (
        <div className="actions">
          <button type="button" className="btn btn-secondary" onClick={backToUsedIn}>
            {t.stockBackToUsedIn.replace('{name}', nameOf(returnTo))}
          </button>
        </div>
      ) : null}
      {d && tab === 'recipes' ? (
        <RecipesTab
          key={openDish}
          initialDish={openDish}
          ctx={ctx}
          d={d}
          storeId={storeId!}
          canEdit={canEdit}
          money={money}
          fail={fail}
          done={done}
        />
      ) : null}
      {d && (tab === 'places' || tab === 'counts' || tab === 'expiry' || tab === 'reports')
        ? (() => {
            const common = {
              ctx,
              storeId: storeId!,
              items: d.items,
              canEdit,
              money,
              fail,
              done,
              shop: d.shop,
            };
            return tab === 'places' ? (
              <PlacesTab {...common} />
            ) : tab === 'counts' ? (
              <CountsTab {...common} />
            ) : tab === 'expiry' ? (
              <ExpiryTab {...common} />
            ) : (
              <ReportsTab {...common} />
            );
          })()
        : null}
      {d && tab === 'suppliers' ? (
        <SuppliersTab ctx={ctx} storeId={storeId!} canEdit={canEdit} fail={fail} done={done} />
      ) : null}
      {d && tab === 'orders' ? (
        <OrdersTab
          key={poDrafts?.key ?? 0}
          ctx={ctx}
          storeId={storeId!}
          items={d.items}
          canEdit={canEdit}
          money={money}
          fail={fail}
          done={done}
          initialDrafts={poDrafts?.drafts}
        />
      ) : null}
      {d && tab === 'transfers' ? (
        <TransfersTab
          ctx={ctx}
          storeId={storeId!}
          items={d.items}
          canEdit={canEdit}
          fail={fail}
          done={done}
        />
      ) : null}
      {d && tab === 'options' ? (
        <OptionsTab
          ctx={ctx}
          storeId={storeId!}
          items={d.items}
          menu={d.menu}
          canEdit={canEdit}
          fail={fail}
          done={done}
        />
      ) : null}
      {d && tab === 'history' ? (
        <>
          {d.moves.length === 0 ? <p className="muted">{t.stockHistoryEmpty}</p> : null}
          <ul className="member-list">
            {d.moves.map((m) => {
              const it = d.items.find((i) => i.id === m.item_id);
              const q = it
                ? splitQty(Math.abs(m.qty_delta), it.unit)
                : { value: String(Math.abs(m.qty_delta)), unit: 'g' as InputUnit };
              return (
                <li key={m.id} className="member-row">
                  <strong>{nameOf(m.item_id)}</strong>{' '}
                  <span className="tabular">
                    {m.qty_delta < 0 ? '−' : '+'}
                    {q.value} {tx(t, `stockU_${q.unit}`)}
                  </span>{' '}
                  <span className="badge">{tx(t, `stockKind_${m.kind}`)}</span>
                  <p className="muted">
                    {new Intl.DateTimeFormat(locale, {
                      timeZone: 'Asia/Bangkok',
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(m.created_at))}
                    {m.note ? ` · ${m.note}` : ''}
                  </p>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}

type Common = {
  ctx: PageContext;
  d: Loaded;
  storeId: string;
  canEdit: boolean;
  money: (n: number) => string;
  fail: (code?: string) => void;
  done: () => void;
};

function ItemsTab({
  ctx,
  d,
  storeId,
  canEdit,
  money,
  fail,
  done,
  onOpenDish,
  initialDetail = null,
  onReorder,
}: Common & {
  onOpenDish: (menuItemId: string, fromItemId: string) => void;
  initialDetail?: string | null;
  /** low stock → pre-filled purchase-order drafts on the Orders tab */
  onReorder?: () => Promise<void>;
}) {
  const { t, lang } = useI18n();
  const [receive, setReceive] = useState<{ item: StockItem; pack?: string } | null>(null);
  const [detail, setDetail] = useState<string | null>(initialDetail);
  const [batch, setBatch] = useState(false);
  const detailItem = d.items.find((i) => i.id === detail);
  const lowCount = d.items.filter(needsReorder).length;
  const [form, setForm] = useState<{
    id: string | null;
    th: string;
    en: string;
    unit: StockUnit;
    cost: string;
    low: string;
    barcode: string;
    kind: 'raw' | 'simple' | 'batch';
    batch: string;
    hidden: boolean;
  } | null>(null);
  // barcode lookup on "Add a stock item" (owner order 4 Dec 2026): a draft the person checks; a pack is suggested when the
  // product states its size
  const [lookupNote, setLookupNote] = useState<
    | { kind: 'exists'; item: StockItem }
    | { kind: 'org'; brand: string | null }
    | { kind: 'off'; brand: string | null; credits: Array<'off' | 'gs1th'> }
    | { kind: 'none' | 'unavailable' | 'offline' | 'bad' }
    | null
  >(null);
  const [suggest, setSuggest] = useState<{ qty: number; unit: StockUnit; on: boolean } | null>(
    null,
  );
  // what the LAST lookup wrote into the form (owner report 5 Dec 2026): scanning a second product must not leave the first
  // product's name behind. A field still holding exactly what the lookup put there belongs to that product and is cleared
  // by the next lookup; a field the person typed or changed is theirs and is kept.
  const autoFill = useRef<{
    code: string;
    th: string;
    en: string;
    unit: StockUnit | null;
  } | null>(null);
  const [scan, setScan] = useState('');
  const [scanMsg, setScanMsg] = useState<string | null>(null);
  const [mv, setMv] = useState<{
    item: StockItem;
    kind: (typeof KINDS)[number];
    qty: string;
    unit: InputUnit;
    cost: string;
    note: string;
    reason?: string;
  } | null>(null);
  const [problem, setProblem] = useState(false);
  const [panel, setPanel] = useState<{
    id: string;
    kind: 'detail' | 'receive' | 'edit' | 'add' | (typeof KINDS)[number];
  } | null>(initialDetail ? { id: initialDetail, kind: 'detail' } : null);
  const [dirty, setDirty] = useState(false);
  const [warn, setWarn] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (panel) panelRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, [panel]);
  const closePanel = () => {
    setDetail(null);
    setReceive(null);
    setMv(null);
    setForm(null);
    setProblem(false);
    setPanel(null);
    setDirty(false);
    setWarn(false);
    setLookupNote(null);
    setSuggest(null);
    autoFill.current = null;
  };
  /** Open one panel (and close any other). Changes not saved yet keep the open panel and say so instead. */
  const openPanel = (next: NonNullable<typeof panel>, apply: () => void) => {
    if (panel && dirty) {
      setWarn(true);
      panelRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    const same = panel?.id === next.id && panel.kind === next.kind;
    closePanel();
    if (same) return; // the same button again closes it
    apply();
    setPanel(next);
  };
  /** Something inside the open panel was saved: it stays open and has no unsaved change any more. */
  const saved = () => {
    setDirty(false);
    setWarn(false);
    done();
  };

  const packName = (p: { qty: number; unit: StockUnit }) => {
    const q = splitQty(p.qty, p.unit);
    return fmt(t.stLookupPackName, { size: `${q.value} ${tx(t, `stockU_${q.unit}`)}` }).slice(
      0,
      40,
    );
  };
  /** Barcode → a draft for the form: the shop's own items first (already there?), then the business, then the open database. */
  const lookup = async (raw?: string) => {
    if (!form) return;
    setSuggest(null);
    const code = normalizeBarcode(raw ?? form.barcode);
    if (!code) return setLookupNote({ kind: 'bad' });
    // another product: take back what the previous lookup filled in (unless the person changed it since)
    const prev = autoFill.current;
    if (prev && prev.code !== code) {
      autoFill.current = null;
      setForm((f) =>
        f
          ? {
              ...f,
              th: f.th === prev.th ? '' : f.th,
              en: f.en === prev.en ? '' : f.en,
              unit: prev.unit && f.unit === prev.unit ? 'g' : f.unit,
            }
          : f,
      );
    }
    const low = code.toLowerCase();
    const pack = d.packs.find((p) => p.active && p.barcode?.toLowerCase() === low);
    const mine =
      d.items.find((i) => i.barcode?.toLowerCase() === low) ??
      (pack ? d.items.find((i) => i.id === pack.itemId) : undefined);
    if (mine) return setLookupNote({ kind: 'exists', item: mine });
    if (typeof navigator !== 'undefined' && navigator.onLine === false)
      return setLookupNote({ kind: 'offline' });
    try {
      const r = await lookupBarcode(ctx.client, storeId, code);
      if (!r.found) return setLookupNote({ kind: r.unavailable ? 'unavailable' : 'none' });
      const p = r.product;
      setForm((f) => {
        if (!f) return f;
        const next = {
          ...f,
          barcode: code,
          th: f.th.trim() ? f.th : (p.name?.th ?? '').slice(0, 80),
          en: f.en.trim() ? f.en : (p.name?.en ?? '').slice(0, 80),
          unit: p.unit ?? f.unit,
        };
        autoFill.current = {
          code,
          th: next.th !== f.th ? next.th : '\u0000',
          en: next.en !== f.en ? next.en : '\u0000',
          unit: p.unit ? next.unit : null,
        };
        return next;
      });
      setSuggest(p.packQty && p.unit ? { qty: p.packQty, unit: p.unit, on: true } : null);
      setLookupNote(
        p.source === 'org'
          ? { kind: 'org', brand: p.brand }
          : { kind: 'off', brand: p.brand, credits: p.credits ?? [p.source] },
      );
    } catch {
      setLookupNote({ kind: 'unavailable' });
    }
  };

  const saveItem = async () => {
    if (!form) return;
    setProblem(false);
    const cost = toCost1000(form.cost || '0', form.unit);
    const inputUnit = inputUnitsFor(form.unit)[0]!;
    const low = parseQty(
      form.low || '0',
      form.unit === 'g' ? 'kg' : form.unit === 'ml' ? 'l' : 'pcs',
    );
    const code = form.barcode.trim() ? normalizeBarcode(form.barcode) : null;
    const batch =
      form.kind === 'raw'
        ? null
        : parseQty(form.batch, form.unit === 'g' ? 'kg' : form.unit === 'ml' ? 'l' : 'pcs');
    if (
      !form.th.trim() ||
      cost === null ||
      low === null ||
      (form.barcode.trim() && !code) ||
      (form.kind !== 'raw' && (batch === null || batch < 1))
    )
      return setProblem(true);
    void inputUnit;
    const values = {
      name: { th: form.th.trim(), ...(form.en.trim() ? { en: form.en.trim() } : {}) },
      unit: form.unit,
      cost_per_1000: cost,
      low_at: low,
      barcode: code,
      kind: form.kind === 'raw' ? 'raw' : 'prep',
      prep_mode: form.kind === 'raw' ? null : form.kind,
      batch_qty: batch,
      hidden: form.hidden,
    };
    // a looked-up pack size: the barcode belongs to the PACK (scanning it at goods in then knows the amount), not the item
    const asPack =
      form.id === null && code && suggest?.on && suggest.unit === form.unit ? suggest : null;
    const r = form.id
      ? await ctx.client.from('stock_items').update(values).eq('id', form.id).select('id')
      : await ctx.client
          .from('stock_items')
          .insert({
            org_id: ctx.orgId,
            store_id: storeId,
            ...values,
            ...(asPack ? { barcode: null } : {}),
          })
          .select('id');
    if (r.error) return fail(r.error.code);
    const newId = (r.data as { id: string }[] | null)?.[0]?.id;
    if (asPack && newId) {
      const pk = await ctx.client.from('stock_packs').insert({
        org_id: ctx.orgId,
        store_id: storeId,
        item_id: newId,
        name: packName(asPack),
        qty: asPack.qty,
        barcode: code,
      });
      if (pk.error) return fail(pk.error.code);
    }
    closePanel();
    done();
  };
  const saveMove = async () => {
    if (!mv) return;
    setProblem(false);
    const q = parseQty(mv.qty, mv.unit);
    if (q === null || (mv.kind !== 'adjust' && q < 0)) return setProblem(true);
    const cost = mv.kind === 'receive' && mv.cost.trim() ? toCost1000(mv.cost, mv.item.unit) : null;
    const { error } = await ctx.client.rpc('stock_move', {
      p: {
        item_id: mv.item.id,
        kind: mv.kind,
        quantity: q,
        ...(cost !== null ? { cost_per_1000: cost } : {}),
        note: mv.note.trim() || undefined,
        ...(mv.kind === 'waste' && mv.reason ? { reason: mv.reason } : {}),
      },
    });
    if (error) return fail(error.code);
    closePanel();
    done();
  };

  const findByCode = (typed?: string) => {
    const code = normalizeBarcode(typed ?? scan);
    // the code read by the camera / scanner stays in the box and every answer names it (owner report 5 Dec 2026: the
    // box used to empty itself and the goods-in box opened out of sight, so a scan looked like it did nothing)
    if (typed !== undefined) setScan(typed.trim());
    if (!code) return setScanMsg(t.stockScanBad);
    const low = code.toLowerCase();
    const pack = d.packs.find((p) => p.active && p.barcode?.toLowerCase() === low);
    const it = d.items.find((i) => i.barcode?.toLowerCase() === low || i.id === pack?.itemId);
    if (!it) return setScanMsg(fmt(t.stockScanNone, { code }));
    const name = localizedName(it.name, lang);
    if (canEdit) {
      // a box with changes not saved yet stays open (openPanel warns there); then only say what was found
      setScanMsg(fmt(panel && dirty ? t.stockScanFoundView : t.stockScanFound, { name, code }));
      openPanel({ id: it.id, kind: 'receive' }, () =>
        setReceive({ item: it, ...(pack ? { pack: pack.id } : {}) }),
      );
      // after the camera sheet has closed (it gives the focus back to its button), bring the goods-in box into view
      window.setTimeout(
        () => panelRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }),
        350,
      );
    } else setScanMsg(fmt(t.stockScanFoundView, { name, code }));
  };

  // ONE panel at a time, opened right under the item it belongs to (owner report 4 Dec 2026); a panel with
  // changes that are not saved yet keeps its place until the person saves or presses Cancel / Close in it
  const panelContent = (): React.ReactNode => {
    if (!panel) return null;
    if (panel.kind === 'detail' && detailItem)
      return (
        <>
          <StockItemDetail
            key={detailItem.id}
            ctx={ctx}
            storeId={storeId}
            item={detailItem}
            packs={d.packs}
            recipes={d.recipes}
            menu={d.menu}
            items={d.items}
            costed={d.costed}
            prepLines={d.prepLines}
            canEdit={canEdit}
            money={money}
            shop={d.shop}
            onClose={closePanel}
            onDone={saved}
            onOpenDish={(dish) => onOpenDish(dish, detailItem.id)}
            fail={fail}
          />
          {!isSimplePrep(detailItem) ? (
            <ItemOpsSettings
              key={`ops-${detailItem.id}`}
              ctx={ctx}
              storeId={storeId}
              item={detailItem}
              canEdit={canEdit}
              fail={fail}
              done={saved}
            />
          ) : null}
        </>
      );
    if (panel.kind === 'receive' && receive)
      return (
        <ReceiveForm
          key={`${receive.item.id}:${receive.pack ?? ''}`}
          ctx={ctx}
          item={receive.item}
          packs={d.packs}
          {...(receive.pack ? { initialPack: receive.pack } : {})}
          money={money}
          shop={d.shop}
          onClose={closePanel}
          onDone={closePanel}
          onSaved={saved}
          fail={fail}
        />
      );
    if ((panel.kind === 'waste' || panel.kind === 'adjust' || panel.kind === 'count') && mv)
      return (
        <form
          className="card admin-card auth-form"
          onSubmit={(e) => e.preventDefault()}
          aria-label={tx(t, `stockKind_${mv.kind}`)}
        >
          <h2>
            {tx(t, `stockKind_${mv.kind}`)}: {localizedName(mv.item.name, lang)}
          </h2>
          <p className="muted">{tx(t, `stockKindNote_${mv.kind}`)}</p>
          <div className="form-row">
            <label className="label" htmlFor="mv-qty">
              {t.stockQty}
            </label>
            <input
              id="mv-qty"
              className="field tabular"
              inputMode="decimal"
              value={mv.qty}
              onChange={(e) => setMv({ ...mv, qty: e.target.value })}
            />
            {inputUnitsFor(mv.item.unit).length > 1 ? (
              <select
                aria-label={t.stockUnit}
                className="field"
                value={mv.unit}
                onChange={(e) => setMv({ ...mv, unit: e.target.value as InputUnit })}
              >
                {inputUnitsFor(mv.item.unit).map((u) => (
                  <option key={u} value={u}>
                    {tx(t, `stockU_${u}`)}
                  </option>
                ))}
              </select>
            ) : (
              <span className="muted">{tx(t, `stockU_${mv.unit}`)}</span>
            )}
          </div>
          {mv.kind === 'receive' ? (
            <div className="form-row">
              <label className="label" htmlFor="mv-cost">
                {fmt(t.stockCostField, { unit: tx(t, `stockPer_${mv.item.unit}`) })}
              </label>
              <input
                id="mv-cost"
                className="field tabular"
                inputMode="decimal"
                value={mv.cost}
                onChange={(e) => setMv({ ...mv, cost: e.target.value })}
              />
            </div>
          ) : null}
          {mv.kind === 'waste' ? (
            <div className="form-row">
              <label className="label" htmlFor="mv-reason">
                {t.siWasteWhy}
              </label>
              <select
                id="mv-reason"
                className="field"
                value={mv.reason ?? ''}
                onChange={(e) => setMv({ ...mv, reason: e.target.value })}
              >
                <option value="">—</option>
                {WASTE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {tx(t, `siReason_${r}`)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <div className="form-row">
            <label className="label" htmlFor="mv-note">
              {t.stockNote}
            </label>
            <input
              id="mv-note"
              className="field"
              maxLength={200}
              value={mv.note}
              onChange={(e) => setMv({ ...mv, note: e.target.value })}
            />
          </div>
          {problem ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
          <div className="actions">
            <AsyncButton type="submit" onClick={saveMove}>
              {t.stockSaveMove}
            </AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={closePanel}>
              {t.menuCancel}
            </button>
          </div>
        </form>
      );
    if ((panel.kind === 'edit' || panel.kind === 'add') && form)
      return (
        <form
          className="card admin-card auth-form"
          onSubmit={(e) => e.preventDefault()}
          aria-label={t.stockAddItem}
        >
          <div className="form-row">
            <label className="label" htmlFor="st-barcode">
              {t.stockBarcode}
            </label>
            <div className="scan-row">
              <input
                id="st-barcode"
                className="field tabular"
                maxLength={40}
                autoComplete="off"
                value={form.barcode}
                onChange={(e) => setForm({ ...form, barcode: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && form.id === null) {
                    e.preventDefault();
                    void lookup();
                  }
                }}
              />
              <ScanButton
                field={t.stockBarcode}
                onCode={(c) => {
                  setForm((f) => (f ? { ...f, barcode: c } : f));
                  if (form.id === null) void lookup(c);
                }}
              />
              {form.id === null ? (
                <AsyncButton
                  variant="secondary"
                  disabled={!form.barcode.trim()}
                  onClick={() => lookup()}
                >
                  {t.stLookupBtn}
                </AsyncButton>
              ) : null}
            </div>
            {form.id === null && !lookupNote ? <p className="muted">{t.stLookupHint}</p> : null}
            {lookupNote?.kind === 'exists' ? (
              <Notice kind="info">
                {fmt(t.stLookupExists, { name: localizedName(lookupNote.item.name, lang) })}{' '}
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    const it = lookupNote.item;
                    closePanel();
                    setDetail(it.id);
                    setPanel({ id: it.id, kind: 'detail' });
                  }}
                >
                  {t.stLookupOpen}
                </button>
              </Notice>
            ) : null}
            {lookupNote?.kind === 'org' ? <Notice kind="success">{t.stLookupOrg}</Notice> : null}
            {lookupNote?.kind === 'off' ? (
              <Notice kind="success">
                {t.stLookupOff}
                {lookupNote.brand ? ` · ${fmt(t.stLookupBrand, { brand: lookupNote.brand })}` : ''}
                {lookupNote.credits.map((c) => (
                  <span key={c}>
                    <br />
                    <small>{c === 'gs1th' ? t.stLookupCreditGs1 : t.stLookupCredit}</small>
                  </span>
                ))}
              </Notice>
            ) : null}
            {lookupNote?.kind === 'none' ? <p className="muted">{t.stLookupNone}</p> : null}
            {lookupNote?.kind === 'unavailable' ? (
              <p className="muted">{t.stLookupUnavailable}</p>
            ) : null}
            {lookupNote?.kind === 'offline' ? <p className="muted">{t.stLookupOffline}</p> : null}
            {lookupNote?.kind === 'bad' ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
            {suggest && form.id === null ? (
              suggest.unit === form.unit ? (
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={suggest.on}
                    onChange={(e) => setSuggest({ ...suggest, on: e.target.checked })}
                  />{' '}
                  {fmt(t.stLookupPack, { name: packName(suggest) })}
                </label>
              ) : (
                <p className="muted">
                  {fmt(t.stLookupPackUnit, { unit: tx(t, `stockUnit_${suggest.unit}`) })}
                </p>
              )
            ) : null}
          </div>
          <div className="form-row">
            <label className="label" htmlFor="st-th">
              {t.stockNameTh}
            </label>
            <input
              id="st-th"
              className="field"
              maxLength={80}
              value={form.th}
              onChange={(e) => setForm({ ...form, th: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="st-en">
              {t.stockNameEn}
            </label>
            <input
              id="st-en"
              className="field"
              maxLength={80}
              value={form.en}
              onChange={(e) => setForm({ ...form, en: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="st-unit">
              {t.stockUnit}
            </label>
            <select
              id="st-unit"
              className="field"
              value={form.unit}
              disabled={form.id !== null}
              onChange={(e) => setForm({ ...form, unit: e.target.value as StockUnit })}
            >
              {STOCK_UNITS.map((u) => (
                <option key={u} value={u}>
                  {tx(t, `stockUnit_${u}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="form-row">
            <label className="label" htmlFor="st-cost">
              {fmt(t.stockCostField, { unit: tx(t, `stockPer_${form.unit}`) })}
            </label>
            <input
              id="st-cost"
              className="field tabular"
              inputMode="decimal"
              value={form.cost}
              onChange={(e) => setForm({ ...form, cost: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="st-low">
              {fmt(t.stockLowAt, { unit: tx(t, `stockBig_${form.unit}`) })}
            </label>
            <input
              id="st-low"
              className="field tabular"
              inputMode="decimal"
              value={form.low}
              onChange={(e) => setForm({ ...form, low: e.target.value })}
            />
          </div>
          <div className="form-row">
            <label className="label" htmlFor="st-kind">
              {t.ppKind}
            </label>
            <select
              id="st-kind"
              className="field"
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as typeof form.kind })}
            >
              {(['raw', 'simple', 'batch'] as const).map((k) => (
                <option key={k} value={k}>
                  {tx(t, `ppKind_${k}`)}
                </option>
              ))}
            </select>
          </div>
          {form.kind !== 'raw' ? (
            <div className="form-row">
              <label className="label" htmlFor="st-batch">
                {fmt(t.ppBatchQty, { unit: tx(t, `stockBig_${form.unit}`) })}
              </label>
              <input
                id="st-batch"
                className="field tabular"
                inputMode="decimal"
                value={form.batch}
                onChange={(e) => setForm({ ...form, batch: e.target.value })}
              />
            </div>
          ) : null}
          <p className="muted">{t.ppKindHint}</p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={form.hidden}
              onChange={(e) => setForm({ ...form, hidden: e.target.checked })}
            />{' '}
            {t.ppHidden}
          </label>
          {problem ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
          <div className="actions">
            <AsyncButton type="submit" onClick={saveItem}>
              {t.stockSaveItem}
            </AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={closePanel}>
              {t.menuCancel}
            </button>
          </div>
        </form>
      );
    return null;
  };
  const panelBox = () => (
    <div
      ref={panelRef}
      className="stock-panel"
      // bubbling, not capture: the field's own onChange must run first (in Chrome a capture-phase state update
      // here swallowed the first key typed into a freshly opened form)
      onChange={() => {
        if (!dirty) setDirty(true);
      }}
      onInput={() => {
        if (!dirty) setDirty(true);
      }}
    >
      {warn ? <Notice kind="error">{t.stockUnsaved}</Notice> : null}
      {panelContent()}
    </div>
  );

  return (
    <>
      <p className="tabular">
        <strong>
          {fmt(t.stockValue, {
            amount: money(d.lots.length > 0 ? lotsOnHand(d.lots).value : stockValue(d.items)),
          })}
        </strong>
      </p>
      {canEdit ? (
        <div className="actions">
          <button
            type="button"
            className="btn btn-primary"
            aria-pressed={panel?.kind === 'add'}
            onClick={() =>
              openPanel({ id: 'new', kind: 'add' }, () =>
                setForm({
                  id: null,
                  th: '',
                  en: '',
                  unit: 'g',
                  cost: '',
                  low: '',
                  barcode: '',
                  kind: 'raw',
                  batch: '',
                  hidden: false,
                }),
              )
            }
          >
            {t.stockAddItem}
          </button>
        </div>
      ) : null}
      {panel?.kind === 'add' ? panelBox() : null}
      {canEdit && onReorder && lowCount > 0 ? (
        <div className="actions">
          <AsyncButton variant="secondary" onClick={onReorder}>
            {fmt(t.stockReorder, { n: String(lowCount) })}
          </AsyncButton>
        </div>
      ) : null}
      {/* one row: the code box takes the room, Scan and Search keep their own size (owner report 4 Dec: the box was a
          sliver next to a wide Search button on a phone); on a narrow screen the buttons drop under the box */}
      <form
        className="form-row scan-lookup"
        onSubmit={(e) => {
          e.preventDefault();
          findByCode();
        }}
      >
        <label className="label" htmlFor="st-scan">
          {t.stockScan}
        </label>
        <div className="scan-row">
          <input
            id="st-scan"
            className="field tabular"
            autoComplete="off"
            value={scan}
            onChange={(e) => setScan(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                findByCode();
              }
            }}
          />
          <ScanButton field={t.stockScan} onCode={(c) => findByCode(c)} />
          <button type="submit" className="btn btn-secondary">
            {t.stockScanGo}
          </button>
        </div>
      </form>
      {scanMsg ? <Notice kind="info">{scanMsg}</Notice> : null}
      {d.items.length === 0 ? <p className="muted">{t.stockEmpty}</p> : null}
      <CountSheet items={d.items} shop={d.shop} />
      {canEdit ? (
        <StockImport ctx={ctx} storeId={storeId} money={money} fail={fail} done={done} />
      ) : null}
      {canEdit ? (
        <RecipeImport
          ctx={ctx}
          storeId={storeId}
          menu={d.menu}
          items={d.items}
          recipes={d.recipes}
          done={done}
        />
      ) : null}
      {canEdit && !batch ? <QueuedReceipts ctx={ctx} storeId={storeId} /> : null}
      {canEdit && !batch ? (
        <div className="actions">
          <button type="button" className="btn" onClick={() => setBatch(true)}>
            {t.rbOpen}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => ctx.navigate('/events')}
          >
            {t.evLink}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => ctx.navigate('/offmenu')}
          >
            {t.omvLink}
          </button>
        </div>
      ) : null}
      {batch ? (
        <ReceiveBatch
          ctx={ctx}
          storeId={storeId}
          items={d.items}
          shop={d.shop}
          onClose={() => setBatch(false)}
          onDone={done}
        />
      ) : null}
      <ul className="member-list">
        {d.items.map((i) => {
          const q = splitQty(i.quantity, i.unit);
          return (
            <li
              key={i.id}
              className={panel?.id === i.id ? 'member-row stock-active' : 'member-row'}
              aria-current={panel?.id === i.id ? 'true' : undefined}
            >
              <div className="member-head">
                <strong>{localizedName(i.name, lang)}</strong>
                <span className="tabular">
                  {q.value} {tx(t, `stockU_${q.unit}`)}
                </span>
                {i.kind === 'prep' ? <span className="badge">{t.ppPrepTag}</span> : null}
                {i.quantity < 0 && !isSimplePrep(i) ? (
                  <span className="badge">{t.stockNegative}</span>
                ) : isLow(i) ? (
                  <span className="badge">{t.stockLow}</span>
                ) : null}
              </div>
              <p className="muted">
                {fmt(t.stockCostPer, {
                  amount: money(fromCost1000(i.costPer1000, i.unit)),
                  unit: tx(t, `stockPer_${i.unit}`),
                })}
                {i.yieldBps < 10_000
                  ? ` · ${fmt(t.slYieldTag, { pct: bpsToPct(i.yieldBps) })}`
                  : ''}
              </p>
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => openPanel({ id: i.id, kind: 'detail' }, () => setDetail(i.id))}
                >
                  {fmt(t.slUsedIn, {
                    n: String(
                      new Set(d.recipes.filter((r) => r.itemId === i.id).map((r) => r.menuItemId))
                        .size,
                    ),
                  })}{' '}
                  · {t.slDetails}
                </button>
              </div>
              {canEdit ? (
                <div className="actions">
                  {KINDS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className="btn btn-secondary"
                      aria-pressed={panel?.id === i.id && panel.kind === k}
                      onClick={() =>
                        openPanel({ id: i.id, kind: k }, () =>
                          k === 'receive'
                            ? setReceive({ item: i })
                            : setMv({
                                item: i,
                                kind: k,
                                qty: '',
                                unit: inputUnitsFor(i.unit)[inputUnitsFor(i.unit).length - 1]!,
                                cost: '',
                                note: '',
                              }),
                        )
                      }
                    >
                      {tx(t, `stockKind_${k}`)}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    aria-pressed={panel?.id === i.id && panel.kind === 'edit'}
                    onClick={() => {
                      const low = splitQty(i.lowAt, i.unit);
                      openPanel({ id: i.id, kind: 'edit' }, () =>
                        setForm({
                          id: i.id,
                          th: i.name.th,
                          en: i.name.en ?? '',
                          unit: i.unit,
                          cost: priceInputValue(fromCost1000(i.costPer1000, i.unit)),
                          low: low.value,
                          barcode: i.barcode ?? '',
                          kind: i.kind === 'prep' ? (i.prepMode ?? 'simple') : 'raw',
                          batch: i.batchQty ? splitQty(i.batchQty, i.unit).value : '',
                          hidden: i.hidden === true,
                        }),
                      );
                    }}
                  >
                    {t.stockEdit}
                  </button>
                </div>
              ) : null}
              {panel?.id === i.id ? panelBox() : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function RecipesTab({
  ctx,
  d,
  storeId,
  canEdit,
  money,
  fail,
  done,
  initialDish,
}: Common & { initialDish: string }) {
  const { t, lang } = useI18n();
  const [dish, setDish] = useState(initialDish);
  const [lineYield, setLineYield] = useState('');
  const [ing, setIng] = useState('');
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState<InputUnit>('g');
  const [bad, setBad] = useState(false);
  const menu = d.menu.find((m) => m.id === dish);
  const lines = d.recipes.filter((r) => r.menuItemId === dish);
  const picked = d.items.find((i) => i.id === ing);
  const cost = setCost(dish, d.recipes, d.setParts, d.costed);
  const hiddenBps = d.dishCosts[dish]?.hiddenBps ?? d.costs.hiddenBps;
  const food = withHidden(cost.cost, hiddenBps);
  const energy = d.dishCosts[dish]?.energy ?? d.costs.energy;
  const price = menu?.prices.base ?? 0;
  const net = priceBeforeVat(price, d.vat.vatBps, d.vat.inclusive);
  const m = menu ? margin(net, food) : null;

  const add = async () => {
    setBad(false);
    const q = parseQty(qty, unit);
    const y = lineYield.trim() ? pctToBps(lineYield) : null;
    if (!dish || !picked || q === null || q < 1 || (lineYield.trim() && (y === null || y < 100)))
      return setBad(true);
    const { error } = await ctx.client.from('recipe_lines').insert({
      org_id: ctx.orgId,
      store_id: storeId,
      menu_item_id: dish,
      item_id: picked.id,
      quantity: q,
      ...(y !== null ? { yield_bps: y } : {}),
    });
    if (error) return error.code === '23505' ? setBad(true) : fail(error.code);
    setQty('');
    setLineYield('');
    done();
  };
  const remove = async (itemId: string) => {
    const { error } = await ctx.client
      .from('recipe_lines')
      .delete()
      .eq('menu_item_id', dish)
      .eq('item_id', itemId);
    if (error) return fail(error.code);
    done();
  };

  return (
    <>
      <ShopCostSettings
        ctx={ctx}
        storeId={storeId}
        costs={d.costs}
        canEdit={canEdit}
        money={money}
        fail={fail}
        done={done}
      />
      <div className="form-row">
        <label className="label" htmlFor="rc-dish">
          {t.stockPickDish}
        </label>
        <select
          id="rc-dish"
          className="field"
          value={dish}
          onChange={(e) => setDish(e.target.value)}
        >
          <option value="">—</option>
          {d.menu.map((x) => (
            <option key={x.id} value={x.id}>
              {localizedName(x.name, lang)}
            </option>
          ))}
        </select>
      </div>
      {menu ? (
        <>
          {lines.length === 0 && !d.setParts.some((x) => x.setItemId === dish) ? (
            <p className="muted">{t.stockNoRecipe}</p>
          ) : null}
          <ul className="member-list">
            {lines.map((l) => {
              const it = d.items.find((i) => i.id === l.itemId);
              const q = it
                ? splitQty(l.quantity, it.unit)
                : { value: String(l.quantity), unit: 'g' as InputUnit };
              return (
                <li key={l.itemId} className="member-row">
                  <strong>{it ? localizedName(it.name, lang) : '—'}</strong>{' '}
                  <span className="tabular">
                    {q.value} {tx(t, `stockU_${q.unit}`)}
                  </span>{' '}
                  <span className="muted tabular">
                    {it ? money(dishCost([l], d.costed).cost) : ''}
                  </span>
                  {it && (l.yieldBps ?? it.yieldBps) < 10_000 ? (
                    <span className="badge">
                      {fmt(t.slYieldTag, { pct: bpsToPct(l.yieldBps ?? it.yieldBps) })}
                    </span>
                  ) : null}
                  {canEdit ? (
                    <div className="actions">
                      <AsyncButton variant="secondary" onClick={() => remove(l.itemId)}>
                        {t.stockRemoveLine}
                      </AsyncButton>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <dl className="preview-list tabular">
            {hiddenBps > 0 ? (
              <>
                <div>
                  <dt>{t.ppIngredientsCost}</dt>
                  <dd>{money(cost.cost)}</dd>
                </div>
                <div>
                  <dt>{fmt(t.ppHiddenLine, { pct: bpsToPct(hiddenBps) })}</dt>
                  <dd>{money(food - cost.cost)}</dd>
                </div>
              </>
            ) : null}
            <div>
              <dt>{t.stockCostOfDish}</dt>
              <dd>{money(food)}</dd>
            </div>
            <div>
              <dt>{d.vat.vatBps > 0 && d.vat.inclusive ? t.stockPriceNet : t.stockPrice}</dt>
              <dd>{money(net)}</dd>
            </div>
            {m ? (
              <>
                <div>
                  <dt>{t.stockProfit}</dt>
                  <dd>{money(m.profit)}</dd>
                </div>
                <div>
                  <dt>{t.stockMargin}</dt>
                  <dd>{formatPctX10(m.pctX10)}%</dd>
                </div>
              </>
            ) : null}
          </dl>
          {energy > 0 ? (
            <p className="tabular">
              {t.ppEnergyLine}: {money(energy)}
            </p>
          ) : null}
          <p className="muted">{t.slCostBasis}</p>
          {canEdit ? (
            <RecipeDraftPanel
              key={`draft-${dish}`}
              ctx={ctx}
              storeId={storeId}
              dishId={dish}
              items={d.items}
              existing={lines.map((l) => l.itemId)}
              fail={fail}
              done={done}
            />
          ) : null}
          <SetPartsEditor
            ctx={ctx}
            storeId={storeId}
            setItemId={dish}
            menu={d.menu}
            parts={d.setParts}
            canEdit={canEdit}
            fail={fail}
            done={done}
          />
          {canEdit ? (
            <DishCostOverride
              key={dish}
              ctx={ctx}
              storeId={storeId}
              menuItemId={dish}
              current={d.dishCosts[dish]}
              fail={fail}
              done={done}
            />
          ) : null}
          {cost.missing.length > 0 ? (
            <Notice kind="error">{t.stockMissingIngredient}</Notice>
          ) : null}
          {canEdit ? (
            <form
              className="card admin-card auth-form"
              onSubmit={(e) => e.preventDefault()}
              aria-label={t.stockAddLine}
            >
              <div className="form-row">
                <label className="label" htmlFor="rc-ing">
                  {t.stockIngredient}
                </label>
                <select
                  id="rc-ing"
                  className="field"
                  value={ing}
                  onChange={(e) => {
                    setIng(e.target.value);
                    const it = d.items.find((i) => i.id === e.target.value);
                    if (it) setUnit(inputUnitsFor(it.unit)[0]!);
                  }}
                >
                  <option value="">—</option>
                  {d.items.map((i) => (
                    <option key={i.id} value={i.id}>
                      {localizedName(i.name, lang)}
                      {i.kind === 'prep' ? ` (${t.ppPrepTag})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-row">
                <label className="label" htmlFor="rc-qty">
                  {t.stockPerPortion}
                </label>
                <input
                  id="rc-qty"
                  className="field tabular"
                  inputMode="decimal"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                />
                {picked && inputUnitsFor(picked.unit).length > 1 ? (
                  <select
                    aria-label={t.stockUnit}
                    className="field"
                    value={unit}
                    onChange={(e) => setUnit(e.target.value as InputUnit)}
                  >
                    {inputUnitsFor(picked.unit).map((u) => (
                      <option key={u} value={u}>
                        {tx(t, `stockU_${u}`)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="muted">{picked ? tx(t, `stockU_${picked.unit}`) : ''}</span>
                )}
              </div>
              <OilHelper
                item={picked}
                onUse={(q) => {
                  if (!picked) return;
                  setUnit(inputUnitsFor(picked.unit)[0]!);
                  setQty(String(q));
                }}
              />
              <div className="form-row">
                <label className="label" htmlFor="rc-yield">
                  {t.slLineYield}
                </label>
                <input
                  id="rc-yield"
                  className="field tabular"
                  inputMode="decimal"
                  value={lineYield}
                  onChange={(e) => setLineYield(e.target.value)}
                />
              </div>
              {bad ? <Notice kind="error">{t.stockInvalid}</Notice> : null}
              <div className="actions">
                <AsyncButton type="submit" onClick={add}>
                  {t.stockAddLine}
                </AsyncButton>
              </div>
            </form>
          ) : null}
        </>
      ) : null}
    </>
  );
}
