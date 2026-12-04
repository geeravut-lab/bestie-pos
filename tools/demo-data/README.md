# Demo data (for showing Bestie POS to a business owner)

Creates **one demo company with four shops**, an account for every role, a catalogue, members, bookings, stock, **9 days of
history (163 bills, varied by weekday and hour)** and **37 paid bills today** that the real database functions book **as each person** (so RLS and permission checks apply). Everything is marked
`[DEMO]` / `@bestiedemo.example`, and one command removes it all before go-live.

```bash
# create + simulate (the password is NOT stored in git; use a throw-away value and never reuse it)
DEMO_PASSWORD='…' SUPABASE_ACCESS_TOKEN=sbp_… node tools/demo-data/run.mjs remote setup simulate

# delete everything demo (the organisation, its shops / bills / receipts / ledgers / audit lines, and the demo accounts)
SUPABASE_ACCESS_TOKEN=sbp_… node tools/demo-data/run.mjs remote cleanup --yes
```

`local` instead of `remote` runs the same files on a throw-away Postgres (`LOCAL_PSQL="psql -h … -d …"`), which is how they are tested.
Running `setup` / `simulate` twice does nothing new (each step checks first); run `cleanup` and start again for a fresh set.

## What is created
| Shop | Profile | Team (login = `<name>@bestiedemo.example`, PIN 1234 for all) |
|---|---|---|
| Island Kitchen | restaurant (VAT 7 %, service 10 %) | `cashier.kitchen.demo`, `waiter.kitchen.demo`, `kds.kitchen.demo`, `bar.kitchen.demo` |
| Breeze Café | cafe | `cashier.cafe.demo`, `kds.cafe.demo` |
| Sunset Salon | salon | `reception.salon.demo`, `stylist.salon.demo` |
| Lotus Spa | spa | `reception.spa.demo`, `therapist.spa.demo` |
| Island Mart | retail (`retail` step, see below) | `cashier.retail.demo`, `manager.retail.demo` |
| all shops | — | `owner.demo`, `manager.demo`, `accountant.demo` (custom role), `stockkeeper.demo` (custom role) |

Also: 8 devices (tills with POS ID, handheld, kitchen / bar screens), ~40 menu items and services (some with barcodes), 8 members
with Bestie Credit and Points, 6 stylists / therapists / rooms, 3 packages, commission rates, information cards, 10 stock items with
recipes, a supplier and a received purchase order, 14 appointments (an online booking, deposits, a no-show fee kept, package visits,
tips), two table-QR guest orders, guest feedback, 4 closed shifts (one 20 baht short).

## The island network (`network` step)
`node tools/demo-data/run.mjs remote network` (needs migration 63 and the demo set up; safe to run again) adds a **second business**, "[DEMO] Palm Beach Co" (one café, `owner.beach.demo`, `cashier.beach.demo`), joins both businesses to the network `koh-phangan`, gives three shops a marketplace listing and three tourists a **Tourist Pass** (fake phones `0999000101`–`103`), and makes bills so that Points are **earned at Breeze Café and spent at Palm Beach** (Anna 12, Liu 6) and **earned at Palm Beach and spent at Lotus Spa** (Dan 20). The clearing statement on `/network` then has a line in each direction (18 points = THB 18.00 and 20 points = THB 20.00) and each business sees only its own lines. The sales are in four files because every file is its own transaction: the Points then have different times and the first-in-first-out order is real. Without `DEMO_PASSWORD` the two new accounts get a random password nobody knows. `cleanup --yes` removes both businesses, the passes and the accounts.

## Karaoke and resort (`phase4` step)
`node tools/demo-data/run.mjs remote phase4` (needs migrations 70, 73 and 74; safe to run again) adds **Sing Along** (karaoke: three rooms, two time packages, VIP 1 running with a package and three songs queued, a reservation for tomorrow 20:00) and **Palm Resort** (resort on the Resort plan: rooms 101–104, Anna in 101 with a Breeze Café bill and a Lotus Spa bill charged to her room, Liu in 102). It uses the existing demo accounts (the owner acts). `cleanup --yes` removes them with everything else.

## The newest modules (`extras` step)
`node tools/demo-data/run.mjs remote extras` (needs migrations 75–81 and the `phase4` step; safe to run again) switches the newer modules on where they fit and makes data to click through: **Island Kitchen** — a delivery platform *LINE MAN* (30 % commission) with one incoming order `DL001` made through the same intake function the server uses, the seller address and a **full tax invoice** `TI-000001` for the latest VAT bill; **Breeze Café** — a self-order kiosk and an online-order page (links and QR at `/kiosk`) and a bill split between room 103 (THB 100) and cash; **Palm Resort** — a nightly rate of THB 1,500 on every room, a guest (Mia Chen, room 103) who checked in two days ago with two nights posted, and an information page; **Sing Along** — online booking of rooms with a 30 % deposit and one guest booking. It uses the existing demo accounts; `cleanup --yes` removes it all. The platform token and the cancel code of the guest booking are not shown anywhere (make a new token at `/delivery`).

## Sets A–D and tours online (`growth` step)
`node tools/demo-data/run.mjs remote growth` (needs migrations 82–88 and the `setup` step; safe to run again) switches the modules of sets A–D on where they fit and makes data to click through: **Island Kitchen** — a *Happy hour* promotion (20 % on weekdays 15:00–17:00), an upsell rule (basil rice suggests iced tea), a waiting list with two parties, the cashier clocked in, three guest feedbacks with two **service cases** (one acknowledged, one resolved), waste with reasons and the business manager's findings; **Breeze Café** — a coffee stamp card (5 stamps = a free latte), a monthly coffee pass and two **draft** LINE campaigns (inactive: nothing is sent and no member consent or LINE contact is faked); **Island Tours** (a new tours shop on the Pro plan) — two tour slots, a guest booking made through the online booking function with a **cash deposit of THB 720.00 recorded into the "Tour desk" till** (so the shift count includes it), and a counter booking with a PromptPay deposit. The tour link and QR are at the bottom of `/tours`. It uses the existing demo accounts; `cleanup --yes` removes it all.

## Cost lots, preps and sets (`cost` step)

`node tools/demo-data/run.mjs remote cost` (needs migrations 98 + 99 and the `setup` step; it runs the `recipes` step first; safe to run again; applied live 3 Dec 2026) fills the new parts of *Stock* at Island Kitchen and Breeze Café as the owner would: **purchase packs** with barcodes (prawns 1 kg bag, rice 5 kg sack, oil 1 l, eggs tray of 30, coconut milk 1 l, Chang crate of 12; milk 2 l bottle, coffee beans 1 kg bag) and **goods in by pack × total paid**, which makes FIFO lots with expiry dates — the second prawn delivery is 15 % dearer, so the managers get a *price up* notice; **yield tests** (prawns 65 % usable + 10 % heads reused, green papaya 80 %); a **prep made to order** (*พริกน้ำปลา*, used by krapao and pad thai) and a **prep kept in batches** (*น้ำซุปไก่*, one run of 2 batches that made 9.5 l, used by tom yum); a **lunch set** with a required *drink in the set* choice whose options stand for the dishes Thai iced tea / young coconut, a **breakfast set** (latte + croissant); the shops' **hidden cost** (3 % / 2 %) and **energy per portion** (฿4 / ฿1.50), the fried fish's own 6 % and ฿8, and a seasoning item marked *hidden* for the hidden-cost suggestion.

## Daily P&L, expenses and the incentive pool (`pnl` step)

`node tools/demo-data/run.mjs remote pnl` (needs migration 102; safe to run again; applied to the live demo on 4 Dec) gives Island Kitchen its running costs in all five kinds — rent 12,000, salaries 45,000 and gas / electricity 6,000 per month, staff meals 60 per head per day, card / QR fees 2.2 % of sales, a waste allowance of 0.4 % of goods in, and a fridge repair of 3,500 yesterday — the targets (food cost 35 %, net 10 %, waste band 0.3–0.5 %, a winning day = both within target, 500 baht per winning day), time-clock days for the team over the last 31 days, and `r5_pnl_history.sql`: bills on every past day of the last 31 that had fewer than three, Monday / Thursday market runs and a little waste every fifth day, ingredients booked for bills paid before the recipes existed, every past receipt and its sale moves dated at the bill's time (a history bill is stored when the step runs; the append-only guards are off for those updates only), and last month's incentive pool recorded once as the owner. On the live demo this gave 31 trading days, 16 winning days and a November pool split between four people.

## Party chips, zones and menu lenses (`party` step)

`node tools/demo-data/run.mjs remote party` (needs migration 105; safe to run again; so far run on the LOCAL demo only) gives every paid table bill of Island Kitchen in the last 31 days party chips the way a waiter would tap them — adults / children from the guest count, a kind of party and where the guests come from, chosen from the bill id so a bill always gets the same chips — but **no gender chips** (the shop's switch stays off). Bills that went through no kitchen screen get a "ready" time 6–18 minutes after they were sent, two dishes were sold out for an evening (logged and dated in the past) and one dish's base price goes up 10 baht with the log entry dated ten days back (the menu price really changes). The order and order-line guards are off for these updates only. Locally this gave 211 bills with chips and 5 menu log entries.

## Places, counts, expiry and fast receiving (`stockops` step)

`node tools/demo-data/run.mjs remote stockops` (needs migrations 100 + 101 and the `cost` step; safe to run again; applied live 4 Dec 2026) gives Island Kitchen a **staff kitchen** and a **Chef's Table** that hold their own stock, two **requisitions** (rice, pork, eggs and vegetables to the staff kitchen; prawns and coconut milk to the Chef's Table) at their FIFO cost, a staff lunch (*use*) and a count at the staff kitchen with a par level on rice; the five usual **shelf-life classes** on the main items (the chilled class may be pushed up to 30 days when frozen); a vegetable lot that expires **tomorrow** and a lime lot that expires **today** marked *use first*; two **count plans** (daily fridge, blind Monday dry store) and one count where pork is 900 g short with its reason; short codes (RICE, PRW, PORK), scale numbers and the market supplier's **scale-label layout**; a regular list *ตลาดเช้า*; and a **receiving batch GR-…** of three lines with a photo of the delivery note (`images/delivery-note-demo.jpg`, a drawn placeholder with no real text or brand).

## Recipes for the whole menu (`recipes` step)

`node tools/demo-data/run.mjs remote recipes` (needs the `setup` step, and the `network` step for Palm Beach Café; safe to run again) gives **every menu item** of the food and drink shops a recipe — Island Kitchen (14 dishes and drinks, 32 ingredients), Breeze Café (11 items, 17 ingredients) and Palm Beach Café (3 items, 11 ingredients) — with Koh Phangan wholesale costs and an opening stock for each new ingredient, written as each shop's owner. *Menu profitability* (`/menu-profit`) then shows 100 % cost coverage and places every dish in one of the four groups; *Stock → Recipes* shows cost, margin and gross profit per dish. Missing ingredients and recipe lines are added; nothing a person typed is changed.

## The till, floor plan and room plans (`till` step)

`node tools/demo-data/run.mjs remote till` (needs migrations 94 and 96 and the earlier steps; safe to run again) gives Island Kitchen and Breeze Café menu sections, lays out Island Kitchen's two zones (Indoor, Beach) as a real restaurant and places the rooms of **Sing Along** (two VIP rooms along the corridor, the small room across it) and **Palm Resort** (three bungalows on the beach, one by the garden) through `save_room_layout`, as the owner would.

## Restaurant ops round 6 (`ops6` step)

`node tools/demo-data/run.mjs local ops6` (needs migration 106 and the setup / extras / full steps; safe to run again; **run only locally so far**) gives Island Kitchen: the **fridge log** switched on with a *Walk-in chiller* (0–5 °C, twice a day) and a *Freezer* (−25 to −18 °C, once a day) and a week of readings — one 8.2 °C three days ago with its corrective action, acknowledged by the manager 15 minutes later; **two more LINE MAN orders** (LM-DEMO-2 with a shop-paid XMAS promotion of 30.00, LM-DEMO-3) through the intake, paid by the platform and handed to riders, LM-DEMO-1 tagged XMAS too; the platform's statement **LINE MAN 2026-W49** imported — two orders match, LM-DEMO-2 differs because the statement took 35.00 of promotion; and the **holding-company feed** set up with the placeholder address `https://hq.example.com/bestie-feed`, **switched off**, with two earlier days already kept as version 1 and shown as sent. Rotating the LINE MAN intake token is part of the step (the old demo token stops working).

## What it does NOT do (honestly)
- **PromptPay and card payments are not simulated**: they only exist when Stripe's signed webhook confirms them, and faking that
  would put pretend Stripe payments in the books. Demo bills are cash, split cash, Bestie Credit and Points.
- **Pictures**: the `setup` step saves 40 placeholder tiles (`make-images.mjs`); the `photos` step replaces 37 of them with real photos from Wikimedia Commons under open licences (`photos/CREDITS.md`, fetched by `fetch-photos.mjs`). Shops and people have no picture field.
- The history bills are ordinary cash bills made the same way as today's, only dated in the past (walk-in sales, no members, so no
  Credit / Points in the past). To allow dates older than the app's two-day offline window, the order table's "business date is
  today" guard is switched off inside that one transaction; nothing else is relaxed.

## Safety
The demo accounts share one password and live in the real project: keep the list private, do not give them real roles, and run
`cleanup --yes` before go-live. No demo account is a platform admin. The helper functions (`demo.*`, which can act as any demo user)
exist only while a run is in progress; the tool drops them at the end.

## The Retail shop and product returns (`retail` step)
```bash
DEMO_PASSWORD='…' SUPABASE_ACCESS_TOKEN=sbp_… node tools/demo-data/run.mjs remote retail
```
Adds **Island Mart** (retail, VAT 7 %) to an existing demo: a cashier and a manager (PIN 1234), a till, six products with barcodes
and stock (30 each), a morning shift, **five sales** (cash, Bestie Credit, Points) and **three returns**: a T-shirt back for cash and on the
shelf, a damaged bottle refunded onto the member's Credit (not restocked), and a wrong-size T-shirt for cash with the Points taken back. The
shift closes with the drawer exactly right (cash refunds leave it). Safe to run again; `cleanup` removes it with the rest.

## Everything else (`full` step)
`node tools/demo-data/run.mjs remote full` (needs migrations 82–89, the `setup`, `retail`, `network`, `phase4`, `extras` and `growth` steps; safe to run again) fills the gaps so every role and module has data: **24 accounts** (cashier / waiter / kitchen / bar per shop, reception and stylist / therapist for salon and spa, retail manager and cashier, resort and karaoke desks, tours cashier and guide, an accountant and a stock keeper with their own roles) sharing the owner demo's password and PIN 1234, devices *Front desk* and *Karaoke desk*, open shifts, Island Tours bills with cash deposits (kept as a fee, refunded), three karaoke bills (one with a package and a split), a resort check-out in cash, stamps and a day pass, a manager discount, a delivery bill paid and a payout, stock lots and a transfer, hair styles, client notes, health forms, a day off and a weekly break, planned shifts and a timesheet, an API key, an AI budget and usage counts, and a guest who switched off sharing with one business. `cleanup --yes` removes it all. The password is passed as `DEMO_PASSWORD` only when `setup` or `retail` runs; `full` copies the owner demo's stored hash.

## Events, buffets and off-menu dishes (`events` step)

`node tools/demo-data/run.mjs remote events` (needs migration 104 and the `pnl` step; safe to run again) gives Island Kitchen a Chef's Table ten days ago (8 of 10 seats paid by transfer, a guest chef and plate hire, a menu costed from two recipes and one typed course plus a wine pairing with no cost yet, prawns / chicken / coconut milk issued and some prawns brought back), the same event copied to next month, a wedding buffet five days ago with two production sheets, and five off-menu dishes on today's bills (one name keyed three times, so the queue suggests a menu item; the crab omelette costed with its real ingredients).

## 4 Dec batch (`comps`, `offmenu2`, `sets`, `ratings`, `labour`, `safety` steps)

Each needs its migration (107–112) and is safe to run again; **applied to the live demo on 4 Dec** (2 comps, 1 PIN-approved off-menu dish with swaps, 1 event on a tour slot, 3 set lines, 144 dish ratings, 3 staffing rules, 3 quotes, 5 checklists with 20 runs, 4 pieces of equipment).

- `comps` (after `pnl`, and `recipes` for comp costs): two comped bills closed at 0, a manager discount, a void with a manager PIN, six drawer openings, exception thresholds and incentive gates (food-cost floor 15 %, feedback cap 20 %, cut-off 2 days) and the freeze.
- `offmenu2` (after `events`; switches `slots.booking` on for Island Kitchen): an off-menu dish approved by a manager PIN, based on a menu item with ingredient swaps and booked from stock when paid; the Chef's Table copy linked to a tour slot.
- `sets` (after `recipes`): *ชุดกลางวันเลือกจานหลัก* (spring rolls, Thai iced tea and a choice of pad Thai or green curry) with paid bills and one open sent bill (the bar sees the tea, the kitchen the food), and a market supplier whose scale labels carry a price check digit.
- `ratings` (after `full` and `ops6`): café option stock and two weeks of sales with options, three weeks of dish ratings (tom yum flagged low), a table rating today, a 6-hour gap on the walk-in chiller and a day of freezer sensor readings with a defrost excursion.
- `labour` (after `cost`): staffing settings and rules for waiter / kitchen / cashier, a planned shift next Monday, a second supplier (Thong Sala Fresh Market) and three quotes, two of them beaten by deliveries.
- `safety` (after `setup`, best after `ops6`): five food-safety checklists with a week of checks (one late, two missed, one critical failure), four pieces of equipment, two services, one fixed and one open breakdown.
