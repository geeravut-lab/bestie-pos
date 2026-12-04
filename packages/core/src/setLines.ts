/**
 * Set menus on the kitchen side (restaurant ops: sets on the kitchen display, the tickets and in reports).
 *
 * A set line ("lunch set") carries a snapshot of the dishes inside it — its fixed parts (`menu_set_parts`) and the dishes chosen
 * through options that stand for a dish (`modifier_option_dishes`) — each with its OWN station. The kitchen display and the
 * kitchen / bar tickets route every part by that station, so the drink of a set reaches the bar and the food the kitchen; the
 * set line itself is shown on a station only when one of its parts belongs there. Bumping stays per ORDER line: the parts carry
 * the state of their set line. When no part has a station the set falls back to its own station (nothing gets lost).
 *
 * The database fills the snapshot by itself on every line it stores (`order_line_parts`); the till fills the same snapshot from
 * its cached menu so a ticket printed before the server answers already shows the parts. The SQL mirror of the routing rule
 * is `line_on_station` / `line_parts_for` (migration 109) and must stay equal to `stationView` below.
 */
import type { SetPart } from './stock';
import type { LocalizedText } from './types';

export type PartStation = 'kitchen' | 'bar';

/** One dish inside a set line, for ONE set (the line's quantity multiplies it). */
export type LinePart = {
  itemId: string;
  name: LocalizedText;
  quantity: number;
  station: PartStation | null;
  /** picked through an option ("one curry of three") rather than a fixed part */
  chosen?: boolean;
};

/** What the screens need of a line to route it. */
export type RoutedLine = {
  station: PartStation | null;
  quantity: number;
  parts?: readonly LinePart[] | null;
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isStation = (v: unknown): v is PartStation => v === 'kitchen' || v === 'bar';

/** The `parts` column of an order line, read defensively; undefined when the line is not a set (or the column is missing). */
export function parseLineParts(raw: unknown): LinePart[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: LinePart[] = [];
  for (const r of raw.slice(0, 40)) {
    if (!isRec(r) || typeof r.item_id !== 'string') continue;
    const name = r.name;
    if (!isRec(name) || typeof name.th !== 'string') continue;
    const q = typeof r.quantity === 'number' && Number.isInteger(r.quantity) ? r.quantity : 1;
    out.push({
      itemId: r.item_id,
      name: {
        th: name.th.slice(0, 120),
        ...(typeof name.en === 'string' && name.en !== '' ? { en: name.en.slice(0, 120) } : {}),
      },
      quantity: Math.min(99, Math.max(1, q)),
      station: isStation(r.station) ? r.station : null,
      ...(r.chosen === true ? { chosen: true } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

/** The snapshot as the database stores it (snake_case), e.g. for a test or the demo. */
export const linePartsToRow = (parts: readonly LinePart[]) =>
  parts.map((p) => ({
    item_id: p.itemId,
    name: p.name,
    quantity: p.quantity,
    station: p.station,
    ...(p.chosen ? { chosen: true } : {}),
  }));

/** The set structure of a menu, as the till caches it. */
export type SetMenuData = {
  parts: readonly SetPart[];
  optionDishes: readonly { optionId: string; itemId: string }[];
};
type PartItem = { id: string; name: LocalizedText; station: PartStation | null };

const byName = (a: LinePart, b: LinePart) =>
  a.name.th < b.name.th ? -1 : a.name.th > b.name.th ? 1 : a.itemId < b.itemId ? -1 : 1;

/** The fixed parts of a set, from the cached menu (empty for an ordinary dish). Same order as the database (Thai name). */
export function fixedPartsFor(
  setItemId: string,
  data: SetMenuData | undefined,
  items: readonly PartItem[],
): LinePart[] {
  if (!data) return [];
  const out: LinePart[] = [];
  for (const p of data.parts) {
    if (p.setItemId !== setItemId) continue;
    const it = items.find((i) => i.id === p.partItemId);
    if (!it) continue;
    out.push({ itemId: it.id, name: it.name, quantity: p.quantity, station: it.station });
  }
  return out.sort(byName);
}

/** The dish an option stands for, or null. */
export function optionDishFor(
  optionId: string,
  data: SetMenuData | undefined,
  items: readonly PartItem[],
): Omit<LinePart, 'quantity'> | null {
  const od = data?.optionDishes.find((x) => x.optionId === optionId);
  const it = od ? items.find((i) => i.id === od.itemId) : undefined;
  return it ? { itemId: it.id, name: it.name, station: it.station, chosen: true } : null;
}

/** Reads the `menu_set_parts` / `modifier_option_dishes` rows the till caches with the menu. */
export function parseSetMenuData(partRows: unknown, dishRows: unknown): SetMenuData {
  const parts: SetPart[] = [];
  for (const r of Array.isArray(partRows) ? partRows : []) {
    if (!isRec(r) || typeof r.set_item_id !== 'string' || typeof r.part_item_id !== 'string')
      continue;
    const q = typeof r.quantity === 'number' && Number.isInteger(r.quantity) ? r.quantity : 1;
    parts.push({
      setItemId: r.set_item_id,
      partItemId: r.part_item_id,
      quantity: Math.max(1, q),
    });
  }
  const optionDishes: { optionId: string; itemId: string }[] = [];
  for (const r of Array.isArray(dishRows) ? dishRows : []) {
    if (!isRec(r) || typeof r.option_id !== 'string' || typeof r.menu_item_id !== 'string')
      continue;
    optionDishes.push({ optionId: r.option_id, itemId: r.menu_item_id });
  }
  return { parts, optionDishes };
}

const routed = (l: RoutedLine) => (l.parts ?? []).filter((p) => p.station !== null);

/** Every station a line has to reach (a set: the stations of its parts; else its own). */
export function lineStations(l: RoutedLine): PartStation[] {
  const r = routed(l);
  if (r.length === 0) return l.station ? [l.station] : [];
  return (['kitchen', 'bar'] as const).filter((s) => r.some((p) => p.station === s));
}

export type StationPart = {
  itemId: string;
  name: LocalizedText;
  /** set quantity × part quantity */
  quantity: number;
  station: PartStation | null;
};

/**
 * How one line shows on a station screen / ticket (`station` null = the expo screen, which shows everything that has a station):
 * whether it shows at all, and which of its parts go under it (indented, quantities already multiplied by the line's quantity).
 */
export function stationView(
  l: RoutedLine,
  station: PartStation | null,
): { show: boolean; parts: StationPart[] } {
  const all = l.parts ?? [];
  const r = routed(l);
  const expand = (ps: readonly LinePart[]): StationPart[] =>
    ps.map((p) => ({
      itemId: p.itemId,
      name: p.name,
      quantity: p.quantity * l.quantity,
      station: p.station,
    }));
  if (r.length === 0) {
    const show = l.station !== null && (station === null || l.station === station);
    return { show, parts: show ? expand(all) : [] };
  }
  const here = r.filter((p) => station === null || p.station === station);
  return { show: here.length > 0, parts: expand(here) };
}
