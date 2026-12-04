# Flow guide — `docs/SYSTEM-FLOWS.pdf`

Thai document of every working flow of Bestie POS: one swimlane diagram per part, a step table (who · what · which menu ·
notice · next), rules and related flows. Modelled on the owner's sample (RooSuk flows).

```bash
node tools/flow-guide/validate.mjs   # check the flows only (fast)
node tools/flow-guide/build.mjs      # validate + build docs/SYSTEM-FLOWS.html and docs/SYSTEM-FLOWS.pdf
FLOW_LOOSE=1 node tools/flow-guide/build.mjs   # while writing: a link to a flow nobody has written yet is only a warning
```

Needs `pnpm install` (fonts IBM Plex Sans Thai + Inter from `node_modules/.pnpm`) and Playwright's Chromium.

The HTML is also read on phones (the app shows it at `/help/flows` and `/guides/system-flows.html`). On a screen narrower
than an A4 page (`@media screen and (max-width: 820px)`, `MOBILE_CSS` in `build.mjs`) the A4 pages become plain blocks,
step-table rows become labelled cards (empty "menu" / "notice" cells are hidden), each diagram fits the width and a tap
shows it 1.25× bigger in a box that scrolls sideways, and a sticky drop-down jumps to any flow. Print and the PDF never
see these rules, and pagination runs at 900 px, so the PDF's pages do not change.

## Files

| File | What it is |
| --- | --- |
| `flows/*.mjs` | The flows. Each file exports `FLOWS`; every file in the folder is loaded. One file per business type: `front.mjs` `back.mjs` `system.mjs` `ops.mjs` (restaurant / café, R), `salon-spa.mjs` (SP), `retail.mjs` (RT), `karaoke.mjs` (KR), `resort.mjs` (RS), `tours.mjs` (TR). |
| `planned.mjs` | Codes of flows of a later round that a flow may already link to (`flow:` of a link node, `related`). |
| `vocab.mjs` | Lanes (who acts, column order, colour recipe), node kinds, business types, and `SECTIONS`: the code letters of each business-type section in reading order (cover, table of contents, flow order and appendix B follow it). |
| `theme.mjs` | Reads the colour tokens from `packages/ui/src/theme.css` (no colour is typed in the generator). |
| `layout.mjs` | Swimlane layout (rows, columns) and orthogonal arrow routing, SVG drawing. |
| `paginate.mjs` | Runs in Chromium: measures text, lays blocks on fixed A4 pages, page numbers, TOC numbers. |
| `validate.mjs` | The checks below; also knows every route of the apps. |
| `content.mjs` | Fixed text: cover, how to read, appendix notes, `BASE_FLOWS` (the restaurant / café flows every other type uses as they are, listed per type in appendix B). |

## A flow

```js
{
  code: 'R12', group: 'หน้าร้าน: …', title: '…', types: ['restaurant', 'cafe'], summary: '…',
  parts: [{ title: '1) …', nodes: [
    { n: 1, lane: 'waiter', kind: 'start', title: '…', screen: 'พนักงานเสิร์ฟ › ผังโต๊ะ /tables', to: [2] },
    { n: 2, lane: 'system', kind: 'decision', title: '…?', detail: '…', to: [[3, 'ใช่'], [4, 'ไม่']] },
    { n: 3, lane: 'waiter', kind: 'link', title: '…', flow: 'R05', to: [4] },
    { n: 4, lane: 'waiter', kind: 'end', title: '…' },
  ] }],
  rules: ['…'], related: ['R05'],
}
```

- Codes: section letters + two digits (`R12`, `SP03`, `RT01`); the document is ordered by section, then by number. In
  service shops the front desk and the stylist / therapist are the `cashier` lane, retail stock work the `stock` lane.
- Lanes: `guest cashier waiter kitchen manager owner stock platform system external`. Kinds: `start step decision system link end`.
- Node numbers run 1..n across the parts of a flow; `to` points at a node of the SAME part (end a part with an end node
  "ไปแผนภาพ 2" instead of an arrow into the next part). Every decision exit has a label.
- `detail`, `screen`, `notify` fill the step table. Write `code` in backticks; a route in `screen` (`/tables`, `/order/<id>`)
  must exist in the apps' routers — the validator checks it.
- Keep a part to about 12–14 nodes: a taller diagram is scaled down to fit its page (the build prints which ones).
- Menu names are the Thai labels of `packages/i18n/src/dict.ts`; facts come from the code. Say what is not built / not tried.

## Checks (`validate.mjs`)

Unique codes · code letters are a section of `SECTIONS` (R, SP, RT, KR, RS, TR) · nodes numbered without gaps · `to` targets exist in the part · lanes / kinds / business types from the
vocabulary · every non-end node has an exit, ends have none · decisions have ≥ 2 labelled exits · link nodes name an
existing or planned flow · related codes exist · every route in `screen` exists (`ctx.path === '…'` in the routers, nav.ts
items, path regexes of guest pages, files under `apps/pos/api`).
