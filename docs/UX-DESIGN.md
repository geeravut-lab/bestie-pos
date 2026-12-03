# UX / UI Design — Bestie POS "Island Breeze"

Last updated: 2026-11-17. Status: **tokens, logo, favicon and base components are built** (Foundation PR).
Role home / landing, bottom bar and illustrated cards are **designed here, built in the next PR** (PHASE1_TASKS §9).

## 1. Feeling → design decisions

The owner wants users to feel **สนุกสนาน (playful) · ร่าเริง (cheerful) · ปลอดโปร่ง (airy) · ปลอดภัย (safe)**, in a tool that is used
all day with wet hands on a tablet at the counter.

| Feeling | What the user sees | How it is built |
|---|---|---|
| Playful | Friendly rounded font (Nunito), big rounded cards (20 px), pill buttons, one sun-yellow "pop" per screen, small illustrations on cards | `--bp-radius-card`, sun/coral accents used sparingly (≈10 %) |
| Cheerful | Sea-teal gradient hero bands, warm yellow badges, check-mark confirmations, gentle press animation | `--bp-brand` gradient, `.badge`, `.btn:active { scale(.98) }` |
| Airy | Pale mint page background, white cards with soft navy-tinted shadow, generous spacing, one column on phones | `--bp-bg #f3fbfb`, `--bp-shadow`, 1.6 line height (Thai needs it) |
| Safe | Deep navy text (never pure black), trustworthy teal as the *action* colour, red reserved for errors/destructive, every status has icon + words, spinner on every action so nothing looks frozen | `--bp-ink`, `--bp-primary`, status tokens, `AsyncButton` |

Koh Phangan story: sea (teal) + sun (yellow) + sunset/coral accent, on sand-white/mint. Not neon, not corporate grey.

## 2. Reference patterns (what leading POS apps do, and what we take)

Synthesised from the benchmark set in PRODUCT_SPEC (Square, Toast, Lightspeed, StoreHub, FoodStory/Wongnai POS, Loyverse). These are widely
known patterns; this round did not open the live apps, so treat as design direction to validate with pilot shops.

| Pattern | Take | Leave |
|---|---|---|
| Large product tiles with a picture, 1–2 taps to add | ✔ cards with illustration/photo, min 44 px targets (POS target 56 px) | dense tables on phones |
| Bottom tab bar on phones, side rail on tablets, sidebar on desktop | ✔ one nav source for all three | hamburger-only navigation |
| Big, always-visible primary action ("Charge") | ✔ a centre "New sale" action in the bottom bar | action hidden in menus |
| Colour-coded order / table status | ✔ but always icon + text too (not colour alone) | colour-only meaning |
| Dark "kitchen display" | ✔ KDS (Thai) gets a high-contrast variant later | dark mode everywhere now |

## 3. Colour tokens (`packages/ui/src/theme.css` — the only file with colour values)

| Token | Hex | Role | Text on it |
|---|---|---|---|
| `--bp-bg` | `#f3fbfb` | page background | ink 13.4:1 |
| `--bp-surface` | `#ffffff` | cards, header, fields | ink, muted 6.1:1 |
| `--bp-mint` / `--bp-sky` | `#d5f7f0` / `#dff1fb` | selected row, hover, info | ink |
| `--bp-ink` | `#0f2d4a` | main text, headings | — |
| `--bp-muted` | `#4f6577` | secondary text | on bg 5.8:1 |
| `--bp-primary` | `#00796f` | buttons, links, focus ring | white 5.3:1 |
| `--bp-primary-hover` / `-pressed` | `#005f58` / `#004d47` | button states; text on mint | white 7.6:1 |
| `--bp-brand` | `#2bd4bf` | **fill only** (hero, badges, charts) | **ink** 7.5:1 (white ✗) |
| `--bp-accent` | `#ff7a59` | **fill only** (promo, counters) | **ink** 5.5:1 (white ✗) |
| `--bp-sun` | `#ffcb3d` | **fill only** ("new", highlights) | **ink** 9.3:1 |
| `--bp-line` / `--bp-field-border` | `#d8e8e8` / `#6a8590` | card edge (decor) / visible input border (3.9:1) | — |
| success / warning / danger / info | see file | status, **always with icon + text** | ≥ 4.5:1 |

Proportion: light surfaces ≈ 70 %, teal ≈ 20 %, sun/coral ≈ 10 %. All pairs above are asserted in `theme.test.ts`;
white-on-brand and white-on-accent are asserted as **failing**, so nobody "fixes" them wrongly.

Per-store theme (later): a store may change only 5 colours (`primary`, `ink`, `bg`, `accent`, `surface`), validated by the same contrast
function before saving (TYPOGRAPHY-COLOR-KNOWLEDGE §3.3). The admin back office always uses the platform theme.

## 4. Typography

`Nunito Variable` (Latin/numbers, rounded and friendly) → `Noto Sans Thai Variable` (Thai, falls in per character) → system. Bundled via
`@fontsource-variable/*` (no Google call at runtime), `font-display: swap`. Body 16 px / 1.6, inputs ≥ 16 px (no iOS zoom), weights 400/600/700/800,
no italics. Scale 12 · 14 · 16 · 18 · 20 · 24 · 30 · 36. Money and counts use `tabular-nums` (`.tabular`).
Thai multi-line text never uses `leading-none/tight`.

## 5. Logo & favicon (built)

- **Mark** (`packages/ui/brand/logo-mark.svg`): a sea-teal rounded tile holding a white **speech bubble** with a rounded navy **"B"**, and a **sun** dot
  on the corner. Reads as: *Bestie* = a friend who talks to you (bubble), *B* for Bestie, sun = good mood / island; teal + navy = trust.
- **Favicon** (`favicon.svg`): simplified for 16 px — bold white B on the tile with the sun dot (no bubble, which would turn to mush).
- Generated, committed: `favicon.ico` (16/32/48), `favicon-32.png`, `apple-touch-icon.png` (180), `icon-192/512.png`, `icon-maskable-512.png`
  (artwork inside the 80 % safe zone), copied into every app's `public/` and referenced from `index.html` + `manifest.webmanifest`.
  Rebuild with `pnpm brand:build`.
- The wordmark "Bestie POS" is live text from the dictionary (`<Brand>`), never baked into an image, so the admin can rename the product.
- **Admin override (queued, PHASE1_TASKS §9):** these files are only the *default*. Following BRANDING-KNOWLEDGE.md, the admin uploads a logo
  (raster image ≤ 1 MB, never SVG) and icon (square PNG 192–1024 px ≤ 512 KB) to a private Supabase Storage bucket; the app serves them at `/brand/logo`
  and `/brand/favicon` (ETag = upload time, fallback = these defaults), `LogoMark` already accepts the override `src`.

## 6. Loading feedback (the "spinner rule", built)

Every action that takes time shows a spinner **at the control that was pressed**, immediately, until the work finishes:

- `<AsyncButton onClick={async () => …}>` → spinner + `aria-busy` + hidden live text "Working on it", extra clicks ignored (ref guard, so two
  taps in the same frame cannot both pass), spinner removed on success **or** failure; failures become an `err_*` code, never an unhandled rejection.
- Menu / bottom-bar items that navigate show a top progress bar + spinner on the tapped item while the next screen loads (built with the router).
- `prefers-reduced-motion`: spinner slows but never disappears (it is a status, not decoration).
- Unit-tested: spinner appears/disappears, 3 rapid clicks → 1 call, synchronous double-click → 1 call, error path clears the spinner.

## 7. Role home / landing (designed — next PR)

One home screen per role, assembled from the **same card list** that drives the sidebar and bottom bar (one nav source; add a page in one place).

**Layout**
- Phone (< 768): sticky header (logo, language, bell) → greeting band (gradient, ink text) → 2-column card grid (wide cards span 2) → **bottom bar**:
  `Home · Orders · [ ＋ New sale ] · Tables/Customers · More`. The centre action is raised and always the primary job of the role.
  "More" opens a sheet (max 85 dvh, scrolls, arrows show hidden items, closes with ✕ / backdrop / Esc / device Back).
- Tablet (768–1100, the main POS device): left **rail** with icons + labels, cards in 3–4 columns, 56 px tap targets.
- Desktop: full sidebar, content `max-w-3xl` for forms, wider for dashboards. Same code, one breakpoint (`md` = 768).
- Safe-area insets honoured; content padded so the last card is never hidden behind the bar. No horizontal scroll anywhere.

**Cards** — every card = illustration (top, 16:10) + title + one-line hint + optional live badge (e.g. "3 open tables").
Illustrations are flat 2-tone SVGs in the Island Breeze palette with the sun-dot motif (sharp at every size, tiny files). Each card has an
`image_url` override so the **admin can upload a replacement per card** (Supabase Storage bucket `card-images`, falls back to the built-in SVG).
Cards of switched-off modules stay visible but grey and non-clickable (feature-flag knowledge: nobody wonders where a menu went).

| Role | Cards (default order) | Centre action |
|---|---|---|
| Cashier | Sell · Tables/Queue · Today's orders · Customers & points · Shift · Receipts | Sell |
| Waiter / staff | Tables · Take order · Ready to serve · Customers | Take order |
| Kitchen / bar (KDS) | Station board (full screen, Thai) | — |
| Manager | Today's sales · Menu · Stock · Staff · Reports · Credit & Points | Sell |
| Owner | Dashboard (all stores) · Modules · Menu · Staff & roles · Devices · Credit liability · AI assistant | Dashboard |
| Platform admin | Branding · Feature flags · Audit trail · AI settings · LINE · Analytics | — |
| Guest | Menu & order · My pass · Book · Pay | Order |

Illustration brief (one SVG each, 3–5 shapes, no text): Sell = tablet with a coin + sparkle; Tables = round table with two stools; Queue = ticket "A12"
with a bell; Orders = receipt roll; Customers = two smiling avatars; Shift = clock + cash drawer; Menu = steaming cup + croissant; Stock = stacked crates;
Staff = apron; Reports = bar chart rising into the sun; Credit = wallet with a leaf; Points = star coin; AI = friendly spark-bubble; Branding = paint palette;
Audit = shield with magnifier; LINE = chat bubble with bell; Guest pass = QR in a palm leaf.

**Always-visible rules:** a "back to <parent>" link on every non-menu page (PWA has no browser Back), shop status (online/offline + queued writes)
in the header, language switch one tap away, errors in plain Thai/English with an icon.

## 8. Accessibility & device checklist (each screen must pass)

390×844 and 1280×800 in both languages; axe no serious violations; `scrollWidth <= clientWidth`; all targets ≥ 44 px (POS targets 56 px);
inputs ≥ 16 px; status not by colour alone; visible focus ring (3 px primary); works with the keyboard; Playwright covers shell + home.

## 9. The till (owner order 2 Dec 2026, after the investor's staff praised Wongnai POS)

Principles taken from Wongnai POS (its cashier screens and the LINE MAN Merchant Center usage guide), drawn in Bestie's own
Island Breeze look (no copy of their brand, colours or icons):

- **One screen, one job.** `/order/<id>` takes the whole screen (`isFocusPath`: no sidebar / top bar / bottom bar). A navy bar
  holds back, the table, bill number, guests and minutes seated, and icon tools (search, customer + points, discounts, print
  the bill, more). Less frequent tools open in drawers that stay mounted (their data loads once).
- **Pictures first, big price.** Tiles show the photo, the Thai name, the English name under it (owner's choice), the price big,
  `×N` once on the bill, "Options" when a choice will be asked, "Sold out" when off.
- **The count is always in sight.** The coral "Items N · N not sent" button opens the bill: a bottom sheet in portrait (the
  iPad on its stand, the default), the right column in landscape (≥ 900 px wide). On a phone a bottom bar adds "Bill" and
  "Send (N)" within thumb reach. Unsent lines can be swiped left to remove.
- **Two-level menu.** Sections (Food / Drinks / Desserts) on top, categories with a picture under them, categories hidden
  outside their display hours (`menu_categories.section`, `.schedule`). A shop that sells mostly scanned products sees rows.
- **Search and scan everywhere.** One full-screen search for Thai / English names, barcodes and SKUs; a handheld scanner works
  on the order screen without opening it.
- **The floor plan is the shop.** Zones are tabs; tables stand where the owner put them (drag, shape, size, rotation, arrow
  keys) with seat dots. One status language, colour + word: free · seated · waiting for food · all served · bill printed,
  waiting to pay (coral) · guest QR order (blue) · calling (red ring). A free table asks "how many guests?" and opens the bill
  (two taps); a busy table opens one sheet (order more, take payment, move / merge / split, table QR, another bill).
- **Cash with a keypad.** Big method buttons, the amount due big, quick amounts, a keypad, the change on a yellow band.
- **Other roles use the same parts:** guest table / kiosk / online-order pages use the same photo tiles; the kitchen display has a
  dark screen option; the waiter phone has the bottom bar; retail gets rows.

## 10. Density (owner order 2 Dec 2026: "everything smaller so every part shows, like Wongnai")

- **One root size sets the scale**: the app is written in `rem`, and `html` is 14 px on tablets / computers, 15 px on phones
  (`packages/ui/src/styles.css`). Tap targets are 40 px (`--bp-touch`), corners 14 / 10 px. Fields stay 16 px on iOS only, so
  Safari never zooms into a field.
- **The till in landscape** (a laptop, an iPad on its side) is a grid: the bill is a full-height right column from under the top bar
  to the bottom, never squeezed under the section tabs and category pictures. Tiles are smaller (8.25 rem, pictures 16:10).
- **A bill line is one row** — quantity, name, status, price and a ▾ button; seat, quantity, note and cancel open under it.
- **Plans fit the screen height** (tables and rooms): a laptop shows the whole zone without scrolling.
- Seated time reads "25 นาที", "2 ชม. 5 นาที", "9 วัน 20 ชม." (a bill left open for days stays readable).

## 11. Phones: wide tables, the lock control (owner report 3 Dec 2026)

- **A table is never squeezed.** Every on-screen `<table>` sits in a `.table-wrap`: below 768 px its cells do not wrap
  (`white-space: nowrap`; a long text cell opts out with `.detail` / `.cell-wrap` and keeps a readable width), the wrap scrolls
  sideways inside its card and a soft edge shadow shows that more columns are there. The page itself never scrolls sideways.
  `scripts/check-conventions.mjs` (rule 4) fails the build for a table without the wrap; printed documents are exempt.
- **Lock / switch person on a phone.** A phone set up as a shop device shows the lock button as an icon in the top bar (the
  word needs room the bar does not have, it stays for screen readers) and a *Lock / switch person* row at the top of the *More*
  sheet. A phone that is not set up shows *Switch person with a PIN* there instead, which opens *Shop devices*.
- **Lock screen actions** (*Start*, *Someone else*) are centred under the keypad.

## 12. Round 1 of the UX proposal (owner choice 3 Dec 2026: theme C, word table as proposed)

- **Staff words** (Wongnai / GPOS): ส่งรายการ, เก็บเงิน ฿x, พักบิล, เปิด/ปิดกะ, เลือกพนักงาน, เครื่องของร้าน, ฟีเจอร์ของร้าน,
  ประวัติการใช้งาน. One thing, one name, on screen and in the guides.
- **Order screen bottom row**: พักบิล · ส่งรายการ (N) · เก็บเงิน ฿x — the charge button is the widest and carries the amount.
- **"More" sheet and sidebar in groups**: หน้าร้าน, จองและบริการ, เมนูและสต็อก, ลูกค้า, รายงาน, ทีมและตั้งค่า, แพลตฟอร์ม; the sheet
  has a search box when it lists more than six items.
- **Only what the shop uses**: switched-off modules are hidden (bottom-bar tabs stay, grey); the owner's home says how many
  and links to *ฟีเจอร์ของร้าน*.
- **Phones**: the menu is a list (photo left, name right) by default.
- **PIN fields** are masked text fields, never `type="password"`, so the browser does not offer to save a PIN as the account
  password.
- Next: round 2 (front / back of house, owner home as figures + groups, open shift on the sell screen), round 3 (theme C),
  round 4 (first-day checklist, practice mode).

## 13. Rounds 2–4 (owner order 3 Dec 2026)

- **Theme C "Island Night"** replaces Island Breeze: ivory background `#faf7f0`, ink `#13202b`, emerald primary `#0f5c4a` (hover `#0c4b3c`, pressed `#093b2f`), navy `#0f2a3f` for the till bar, soft mint / sky fills, gold `#a8843f` only as a thin line under the home greeting and in badges. Fonts: Inter + IBM Plex Sans Thai for every screen; Cormorant Garamond + Noto Serif Thai only for the home greeting. Bright fills still carry ink text; contrast is unit-tested.
- **Front of house / back office**: a two-button switch for the owner, a manager and the platform administrator — in the top bar from 768 px, on the home page and at the top of *More* on phones. It filters the home tiles, the sidebar and *More*; the bottom bar keeps its tabs.
- **Owner / manager home**: setup checklist (until done) → today's figures card → *things to look at today* → tiles grouped like *More* (icon + name + one-line hint, a row on phones, a grid on wider screens) → a link to *How to use it, step by step*.
- **Till**: after the PIN the till opens on selling; a shift bar sits on top of the floor plan and the sell screen until a shift is open; a *Practice* pill in the top bar while practice mode is on.
- **First day**: three questions on *Shop features*, practice mode and one-task lessons on `/help`.
- **Big cards carry realistic photos** (cashier, waiter, kitchen, guest homes), colour-graded to theme C; the drawn illustrations remain for pages that are not built yet and as the fallback.
