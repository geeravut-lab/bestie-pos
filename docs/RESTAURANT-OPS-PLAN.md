# Restaurant operations plan — cost, stock and daily profit

Owner order 3 Dec 2026: the restaurant / café team sent 23 requests (`BestiePOS_Improvements.md`). Research report:
`reports/แผนปรับปรุง POS ร้านอาหาร.md` (not in git). Proposal page approved by the owner the same day ("อนุมัติทั้งแผน").
Build in the order below; each round ends with tests, demo data, guide updates and a PR. Live migrations still need the owner's
approval each time.

## Owner answers (3 Dec 2026)

| | Question | Answer |
|---|---|---|
| A | Costing method | **FIFO by lot** (latest price shown next to it) |
| B | Staff food and Chef's Table storage | **Physically separate** → they are stock-holding cost centres with their own counts |
| C | Waste 0.3–0.5 % | Of **food purchases** (the base foreign systems use) |
| D | Incentive split | By **days worked** (from the time clock) |
| E | Guest gender by observation | Build male / female / LGBTQ buttons with a **switch the owner / admin turns on or off** (off until switched on) |
| F | Fridges | **Manual log first**, designed for sensors later |
| G | Holding-company portal | **Design the feed now**; the owner talks to their IT later |
| H | Accountant / lawyer questions | Use the recommendations until they answer |
| — | AI | Use AI wherever it makes the team faster and makes fewer mistakes — always a draft a person confirms; code computes every number |

## Inputs from the photos the team sent

1. **Wongnai POS stock item**: price per base unit (0.12 / g), a *conversion rate* button (pack → base unit), maximum quantity,
   safety stock, *acceptable difference* (count tolerance), current stock. → packs (round 1), par level and count tolerance (round 2).
2. **Wongnai POS ingredient list**: 475 ingredients, each with *number of menus* (e.g. galangal in 18 menus) and a shared / central
   flag. → where-used count (round 1) and an import from a Wongnai export so 475 items are not typed again (round 1b).
3. **Whiteboard — monthly inventory report on the 5th**: (1) brought forward qty / value, (2) purchases of the month, (3) issues of
   the month for every item, (4) closing balance, (5) usage of the month. → stock movement report per cost centre (round 2).
   Shelf-life classes for F&B: 7 days, (second line unreadable — ask the team), packaged, half a year (6 months), a full year (12
   months). → shelf-life classes as data (round 2).

## Rounds

| Round | Items | Content |
|---|---|---|
| 1a | 2, 3, 16 | Purchase packs (convert to base unit), **FIFO cost lots** (lot cost fixed; a shortfall is costed at the latest price, never re-costed), price history + price-rise alert, yield % on the item and per recipe line, yield test, by-product credit, where-used count and list |
| 1b | 4, 5, 17 | Prep items with their own recipes (simple = exploded at sale; batch = production log making a lot), hidden cost % (Q factor from the shop's own figures), frying oil per change, energy line per dish shown apart, set menus built from menu items, options that stand for a dish |
| 1c | 4, 5 (data entry) | **AI recipe draft** from pasted text / a photo (a person confirms every line), import of stock items and recipes from a Wongnai POS export |
| 2 ✅ | 1, 9, 12, 14 | Storage places and cost centres (staff food, Chef's Table, events) with requisitions / returns and their own stock and counts, receiving by pack barcode / scale barcode (layout per supplier) / GS1 / short codes / market-run template with photo, **AI reading of delivery notes** (draft, a person confirms), count plans daily / weekly / monthly, multi-unit counts, partial containers by weight (tare), actual-vs-theoretical variance, expiry alerts by shelf-life class, near-expiry actions (use first / promote / transform / freeze / waste), best-before extension only within the Thai storage-time ceilings, monthly inventory report (whiteboard), daily prep plan from the forecast |
| 3 ✅ | 8, 19, 11 | Shop expenses with four drivers (per month ÷ days, per head per day, % of sales or purchases, one-off), staff meals easy mode, comps with a reason as marketing, waste estimate 0.3–0.5 % of purchases, daily P&L with targets and alerts, exception dashboard, incentive pool 500 THB per winning day split by days worked, payroll file |
| 4 ✅ | 6, 7, 10 | Events (Chef's Table, buffets) as costing units with three levels of detail, seats sold through slots with deposits, event P&L, buffet consumption per head; off-menu button with swaps and a "no recipe yet" queue |
| 5 ✅ | 20, 18, 21 | Party chips (adults / children, party type, local / visitor) and the switchable gender chips, zone / floor reports with RevPASH spread over seated time, menu lenses (profit per kitchen minute, pairs, lost sales from sold-out, price changes, voids) |
| 6 ✅ | 22, 13, 15 | Delivery money per order + statement reconciliation + campaign results + handover stamp, Grab partner API adapter (needs partnership), fridge log → sensor webhooks with escalation, scheduled portal feed (push API / file drop / pull API) |

## Rules that hold for every round

- Quantities are whole base units (g, ml, pcs); money is whole satang; costs are satang per 1,000 base units.
- History is append-only (moves, lots, lot uses, production, requisitions, incentive payouts); corrections are new rows.
- A sale is never blocked by stock. A stock error never stops a bill from closing.
- Every module is in the registry, off by default unless the profile needs it, with RLS and tests.
- AI drafts, people confirm, code computes. No AI output becomes a number without a person's tick.

## Status

- Round 1 (1a–1c) built and live (migrations 98–99, demo step `cost`).
- Round 2 built and live (migrations 100–101, demo step `stockops`).
- Round 3 built and live (migration 102: expenses, daily P&L, alerts, incentive pool; demo step `pnl` with 31 days). Migration 103 (live 4 Dec) puts a sale on the day its receipt was issued.
- Round 4 built and live (migration 104: events, buffet production sheets, off-menu dishes and their review; demo step `events`).
- Still to ask the team: the second shelf-life class on the whiteboard (unreadable), and the storage-time ceilings the shop wants
  per class before freezing is allowed.
- Round 5 built and live (migration 105: party chips on bills with the owner-controlled gender switch off by default, party report, zones /
  floors with RevPASH spread over seated time, menu lenses; demo step `party`). Lawyer question on inferred gender: LEGAL-DRAFTS §8.7.
- Round 6 built and live (migration 106: delivery money per bill, platform statements + reconciliation, campaign results, rider handover, Grab adapter not wired; fridge log with sensor door and escalation; holding-company feed push / pull / file; demo step `ops6`). Not tried against a real sensor, Grab or a holding-company endpoint. Still to ask the team: the second
- **4 Dec batch** (owner order, 9 items; migrations 107–112, **built, tested, applied to the live database and deployed on 4 Dec (PR #114)**): round 3 leftovers (comps with a reason as their own P&L line, exceptions per person / shift, staff see the incentive, quality gates: food-cost floor, feedback cap, cut-off freeze) — 107; off-menu by manager PIN, swaps from a base dish, events linked to tour slots, AI event menu — 108; set parts on the kitchen screen and tickets, set sales spread over their dishes, returned sets restock their dishes, offline receiving, label tester and stronger GS1 / scale reading — 109; popular add-ons with cost, guest ratings per dish, fridge KPIs — 110; schedule staff by sales, supplier price comparison and quotes — 111; food-safety checklists and the equipment maintenance log — 112. Demo steps `comps offmenu2 sets ratings labour safety` applied to the live demo on 4 Dec. System flow document `docs/SYSTEM-FLOWS.pdf`.
