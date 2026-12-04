# Environment, deploy and secrets

Last updated: 2026-11-17. Replaces the Firebase emulator setup in the original plan (see DECISIONS.md).

## 1. Where things run

| Piece | Where | Notes |
|---|---|---|
| Code | GitHub `geeravut-lab/bestie-pos` | PRs run CI (`.github/workflows/ci.yml`) |
| Web apps + Functions | Vercel — production `https://bestie-pos.vercel.app/` | Project root `apps/pos` (see §4) |
| Auth / DB / Storage / Realtime | Supabase `https://pqomylchauwecpgqxoad.supabase.co` | RLS on every table |
| Local dev DB (optional) | `supabase start` (Docker) using `supabase/config.toml` | emulator equivalent |

## 2. Variables

Public (shipped to the browser — `VITE_` prefix, safe to be seen):

| Name | Value | Where to get it |
|---|---|---|
| `VITE_SUPABASE_URL` | `https://pqomylchauwecpgqxoad.supabase.co` | known |
| `VITE_SUPABASE_ANON_KEY` | anon key | Supabase Dashboard → Project Settings → API |
| `VITE_SITE_URL` | `https://bestie-pos.vercel.app` | known |
| `VITE_AIVORA_HUB_URL` | `https://aivora-lc.netlify.app` (default) | Aivora hub |
| `VITE_AIVORA_APP_SLUG` | the slug registered for Bestie at the hub (empty = no LINE button) | **needed from the owner** |

Server only (Vercel Functions in `apps/*/api`, code in `functions/`) — **never** a `VITE_`/`NEXT_PUBLIC_`/`PUBLIC_` prefix:

| Name | Purpose |
|---|---|
| `SUPABASE_URL` | same URL, read by server functions |
| `SUPABASE_SERVICE_ROLE_KEY` | bypasses RLS. SSO exchange, webhooks, cron only. Never logged, never returned. |
| `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_BASIC_ID`, `LINE_CODE_SECRET` | LINE webhook signature, push, OA id for links, HMAC key for link codes (random, **not** the channel secret). Webhook URL to register: `https://bestie-pos.vercel.app/api/line/webhook` |
| `RESEND_API_KEY`, `EMAIL_FROM` | **Reminder e-mails to guests who booked online** (sent by `/api/notify/tick`, through Resend's HTTP API). `EMAIL_FROM` is a sender Resend has verified, e.g. `Bestie <no-reply@your-domain>`. **Test mode:** `EMAIL_REDIRECT_TO=<your address>` sends EVERY e-mail to that one address instead (subject `[TEST → intended address] …`) — needed while the shared sender `onboarding@resend.dev` is used, which Resend only lets write to the account's own address; remove it once a domain is verified. Without both, no e-mail is sent and the reminder is retried until the appointment starts (a LINE reminder still works). This is separate from the Supabase Auth SMTP, which only sends sign-in e-mail. |
| `PAYMENT_GATEWAY` | Which payment provider is active (default `stripe`; leave unset for Stripe). A name that is not registered in `functions/src/gateway.ts` makes online payments answer "not configured". |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe payment gateway (PromptPay QR + card reader). The secret key must be an `sk_` / `rk_` key (a publishable `pk_` key is refused). **Stripe Dashboard → Developers → Webhooks → add endpoint `https://bestie-pos.vercel.app/api/stripe/webhook`** with events `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`; its signing secret is `STRIPE_WEBHOOK_SECRET`. Use test keys first. |
| `PAYMENT_GATEWAY`, `OMISE_SECRET_KEY`, `OMISE_WEBHOOK_SECRET` | Optional second provider. `PAYMENT_GATEWAY` = `stripe` (default) or `omise`. With `omise`: PromptPay QR only (no card reader); `OMISE_SECRET_KEY` is the `skey_…` secret key, `OMISE_WEBHOOK_SECRET` the endpoint secret of **Omise Dashboard → Webhooks → `https://bestie-pos.vercel.app/api/omise/webhook`** (event `charge.complete`). Unverified against a real account: test mode first. |
| *(later)* `CRON_SECRET` | authenticates scheduled-function calls (constant-time compare) |
| `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY` (alias `GOOGLE_AI_API_KEY` accepted) | AI assistant providers. Set as *Sensitive* in Vercel. **Never use a free-tier key with real customer data.** The admin screen shows only set / missing. |
| `YOUTUBE_API_KEY` | Karaoke song search (`/api/guest/karaoke?q=`): a **YouTube Data API v3** key (Google Cloud → APIs → *YouTube Data API v3* → Credentials → API key, restrict it to that API). Server only, *Sensitive*. One search costs 100 quota units and the default quota is 10,000 a day (about 100 searches; the server caches a query for 10 minutes and only searches for a room whose timer is running). Without it the guest page says search is off and offers the paste-a-link box, which needs no key. |
| `AIVORA_APP_SLUG`, `AIVORA_HUB_EXCHANGE_URL`, `SITE_HOST` | SSO exchange function (`/api/sso-exchange`); slug **needed from the owner** |

Guards: `packages/supabase` throws on a secret-looking name with a public prefix, and
`scripts/check-conventions.mjs` fails CI if one appears in the repo.

## 3. Local development

```bash
pnpm install
cp .env.example .env.local      # fill VITE_SUPABASE_ANON_KEY
pnpm dev:pos                    # http://localhost:5173  (admin 5174, guest 5175) — reads the root .env.local
pnpm check                      # same as CI
```


## 4. Vercel setup

**Already applied via the Vercel API (2026-11-17)** for project `bestie-pos` (team `geeravut-lab`): Root Directory `apps/pos`, framework Vite,
Node 22.x, "include source files outside root" on, **Preview deployments disabled** (only `main` → production deploys),
Vercel Authentication limited to previews so the production URL stays public, env vars below set (`SUPABASE_SERVICE_ROLE_KEY` as *Sensitive*, production only).
The first production deploy happens when a PR is merged into `main`. The build was dry-run locally with `vercel pull` + `vercel build --prod`
(static output + `/api/health` function both OK). Manual steps, if the project is ever recreated:

1. Import the GitHub repo `geeravut-lab/bestie-pos` as a project named `bestie-pos`.
2. **Root Directory:** `apps/pos` and keep *"Include source files outside of the Root Directory"* ON
   (needed for `packages/*` and `functions/`). Framework preset: Vite. `apps/pos/vercel.json` holds install/build/output and the SPA rewrite.
3. Add the variables in §2 under Settings → Environment Variables (Production + Preview). Add `SUPABASE_SERVICE_ROLE_KEY` as *Sensitive*.
4. Production branch = `main`. Every PR gets a preview URL. Smoke test after deploy: `GET /api/health` →
   `{"ok":true,...,"config":{"supabaseUrl":true,"serviceRoleKey":true}}`.
5. In Supabase → Authentication → URL Configuration add `https://bestie-pos.vercel.app/**` (and preview/localhost URLs) as redirect URLs.

`apps/admin` and `apps/guest` carry their own `vercel.json` so they can become separate Vercel projects later.

## 5. Traps already known (from the knowledge files)

- Asset paths absolute + `base: '/'`; the SPA rewrite excludes `api/`, `assets/` and anything with a file extension so a missing JS/CSS is a 404, not `index.html` with status 200 (SSO doc, step 1).
- Never read the service_role key in browser code; never exchange SSO tickets from the browser.
- Migrations and deploys are not atomic: code must tolerate a column that does not exist yet (`42703` / `PGRST204` / `23514`).

## 6. Stripe test-mode run (do this once before any pilot shop takes a real payment)

The build environment cannot reach Stripe, so the PromptPay / card-reader code is covered by tests with a fake Stripe, not by a
real run. With **test** keys in Vercel (`STRIPE_SECRET_KEY=sk_test_…`, `STRIPE_WEBHOOK_SECRET=whsec_…` of a test-mode endpoint):

1. Stripe Dashboard (test mode) → Developers → Webhooks → endpoint `https://bestie-pos.vercel.app/api/stripe/webhook`, events
   `payment_intent.succeeded`, `payment_intent.payment_failed`, `payment_intent.canceled`.
2. Enable **PromptPay** under Settings → Payment methods (Thai account). For cards: order / register a Terminal reader and put its id
   (`tmr_…`) in Back office → Shop devices → the till's "Stripe card reader ID".
3. On a bound tablet: open a bill → **Take payment → PromptPay QR**. Expect a QR image. In test mode use Stripe's test payment tools
   to complete it → the screen should switch to the receipt by itself and the receipt number should look like `A+000001`.
4. Cancel a QR: the attempt becomes `canceled`, the next QR works, and no receipt number is skipped.
5. Pay with cash on the same bill after cancelling: receipt `A-00000N` (offline series) as before.
6. Try a mismatch on purpose (add an item while the QR is open, then complete the payment): the attempt must become `needs_review`,
   the bill stays open, and an audit line `payment.tender` with `review: true` appears.
7. Card reader (if you have one): **Take payment → Card → send the amount**; tap a test card; same receipt / series behaviour.

If a step differs from what Stripe actually returns (field names, the PromptPay e-mail rule, reader availability in Thailand),
fix `functions/src/stripe.ts` and its tests — nothing else depends on Stripe's wire format.

### The guided checker (`pnpm stripe:check`) — run it while you do the steps above
It does not pay anything and changes nothing: it asks Stripe (test key) and the database (SELECT only) and tells you, in Thai, which
step worked. Needs `SUPABASE_ACCESS_TOKEN` (a personal token, like `pnpm pilot:check`) and, optionally, `STRIPE_SECRET_KEY=sk_test_…`
(a live key is refused). Without the Stripe key it still checks the database side.

```bash
SUPABASE_ACCESS_TOKEN=sbp_… STRIPE_SECRET_KEY=sk_test_… pnpm stripe:check --guided
```

`--guided` prints what to do on the tablet for each step, waits for Enter, then checks (type `s` to skip a step). Without `--guided`
it checks everything that already happened in the last `--since 90` minutes (so Claude can run it for you once you say "done").
Steps: 0 Stripe account / PromptPay enabled / webhook address and events / readers · 1 PromptPay paid and the bill closed by itself
(receipt `A+…`, one payment of the right amount, the webhook arrived) · 2 cancelled QR, new QR, no hole in the receipt numbers ·
3 cash after a cancel uses `A-…` · 4 changed amount → `needs_review`, bill stays open, audit line, managers told · 5 card reader
(optional) · 6 guest pays from the table page (optional) · 7 several PromptPay shares on one bill (optional). It cannot judge the
look of the QR, printers, or anything on the screen: look at those yourself.

### Guest PromptPay at the table (add to the test-mode run)
1. In **Billing & points** choose the device whose receipts guest payments use.
2. Open a table's QR page (`/t/<token>`) on a phone, order, let staff send the lines, press **Pay with PromptPay**: a QR appears.
3. Pay it with a Stripe test PromptPay payment; within ~3 s the page shows **Paid** and the receipt number `X+000001`; the bill is closed on the till.
4. Press **Cancel payment** on a second attempt: the QR disappears and the intent is cancelled in the Stripe dashboard.
5. Reload the page while a QR is live: the same QR returns (no second intent).

## 7. Crypto top-up (module `credit.topup.crypto`) — only after the lawyer's sign-off
Server-only variables (never a public prefix):

| Name | Purpose |
|---|---|
| `TRONGRID_API_KEY` | TronGrid API key (reads USDT-TRC20 transfers into the company wallet; read-only) |
| `ETHERSCAN_API_KEY` | Etherscan API key (USDT-ERC20 transfers; read-only) |
| `CRON_SECRET` | secret for `/api/crypto/poll` (constant-time compare) |
| `TRONGRID_BASE_URL`, `ETHERSCAN_BASE_URL`, `ETHERSCAN_CHAIN_ID` | optional, https only: point the chain readers at a test network (Shasta / Sepolia); leave unset for the mainnet |
| `PRICE_URL_COINGECKO`, `PRICE_URL_THAI_TICKER` | optional: override the two public price sources (the Thai exchange's public ticker is read for the PRICE only) |

- **Scheduler:** `vercel.json` has **no** cron entry on purpose (a per-minute cron is refused on a Hobby plan and would break the deploy). On a Pro plan add `"crons": [{ "path": "/api/crypto/poll", "schedule": "* * * * *" }]`; otherwise call `GET /api/crypto/poll` with `Authorization: Bearer $CRON_SECRET` from any scheduler (GitHub Actions `schedule`, cron-job.org …). Until then staff use **Check now** on a request (rate limited).
- **Before real money:** run the whole flow on **Tron Shasta / Ethereum Sepolia** with test USDT; confirm the TronGrid, Etherscan and price-source response shapes (marked ⚠️ in `functions/src/crypto-*.ts`); set the company wallet (read-only address) and print its 6+6-character card for the shop; get the lawyer's file uploaded and `legal_sign_off.cryptoTopup` set by the platform admin.

- **Where the keys come from (so the test run can start):**
  - **`TRONGRID_API_KEY`** — free: sign up at trongrid.io → *Dashboard* → *API Keys* → *Create API Key*. The key is for the **mainnet**; for the **Shasta test network** set `TRONGRID_BASE_URL=https://api.shasta.trongrid.io` (the same key works).
  - **`ETHERSCAN_API_KEY`** — free: sign up at etherscan.io → *My Profile* → *API Keys* → *Add*. Bestie uses **Etherscan API V2** (`https://api.etherscan.io/v2/api`, one key for every chain): the mainnet needs nothing more; for **Sepolia** set `ETHERSCAN_CHAIN_ID=11155111`. (`ETHERSCAN_BASE_URL` is only for another address; the old V1 address no longer works at Etherscan.) Not run against the live service from the build environment — check Etherscan's current documentation before the run.
  - **Test USDT** — Shasta: the faucet at shasta.tronex.io (TRX) and the Shasta USDT faucet / a test token you deploy yourself; Sepolia: a Sepolia ETH faucet (Alchemy / Infura / Google Cloud web3 faucets) and a test ERC-20 such as the Circle USDC testnet faucet (faucet.circle.com) — the chain adapter takes the token contract address as data, so any test token with the same shape works.
  - The test run itself needs a person (making a transfer from a test wallet to the company wallet); the sandbox that builds Bestie cannot reach these services.

## 7b. Google Wallet pass for the Tourist Pass (optional)
Server-only variables, all three needed (without them the *Add to Google Wallet* button simply does not appear):

| Name | Purpose |
|---|---|
| `GOOGLE_WALLET_ISSUER_ID` | the issuer id shown in the Google Wallet console (pay.google.com/business/console), digits only |
| `GOOGLE_WALLET_SA_EMAIL` | the service account's e-mail (`…@…iam.gserviceaccount.com`) that is allowed to issue passes for that issuer |
| `GOOGLE_WALLET_PRIVATE_KEY` | that service account's private key (PEM; write line breaks as `\n`) — used only to sign the save link |

Steps: Google Wallet console → create an issuer → *Google Wallet API* → add the service account as a user of the issuer. A pass is signed as an RS256 JWT (`functions/src/wallet.ts`); nothing is stored at Google until the guest taps *Add*. **Apple Wallet is not built:** a `.pkpass` must be signed with an Apple Developer certificate (US$99 a year) that only the owner can obtain.

## 8. Notifications (in-app inbox + LINE) — what to set so the LINE messages actually leave
The in-app bell and inbox (`/notifications`) work with nothing to set up. Delivery to LINE needs:

| Name | Purpose |
|---|---|
| `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CODE_SECRET`, `LINE_BASIC_ID` | the LINE Official Account (same as account linking, §2) |
| `CRON_SECRET` | secret for `/api/notify/tick` (the same one as the crypto poll can be used) |

- **Scheduler (done in the repo):** `.github/workflows/tick.yml` calls the tick every 10 minutes. **One-time steps:** GitHub → the repository → Settings → Secrets and variables → Actions → *New repository secret* → name `CRON_SECRET`, value = the same string as the Vercel variable `CRON_SECRET` → Add. Then Actions → *tick* → *Run workflow* once and open the run: it must print `HTTP 200`. (GitHub may start a run a few minutes late and pauses scheduled workflows in a repository with no activity for 60 days; open *Actions* and re-enable if that happens.) Other schedulers (cron-job.org, Vercel Cron on Pro) work the same way.
- **Scheduler (any):** call `GET|POST /api/notify/tick` with `Authorization: Bearer $CRON_SECRET` **every 1–5 minutes** (GitHub Actions `schedule`, cron-job.org, or Vercel Cron on a Pro plan). Each call (1) writes the **daily sales summary** from 21:00 Bangkok time on (safe to repeat: one per shop per day), (2) sends what is due to LINE, (3) tidies old rows once an hour (guest contacts, hair photos, audit retention). Without a scheduler the inbox still fills; LINE messages simply wait in the queue and expire after 24 hours (a late "order ready" is not news).
- **Monthly cap:** `notification_settings.line_monthly_cap` (default 200 pushes a month — the free LINE plan) with `line_reserve` (default 20) kept for **urgent** notices (a payment that needs review, a large cash difference). Change them in the database; an admin screen comes later.
- **If LINE rejects the token (401/403)** the tick stops and holds the queue for 6 hours (`notification_settings.halted_until`), then tries again.
- Test: link LINE on the account page, take a PromptPay test payment (§6) → the owner gets a "Payment received ฿…" card within one tick.

## 9. AI for guests and menu drafting (modules `ai.guest`, task `menu_tags`)
Set `ANTHROPIC_API_KEY` and/or `GOOGLE_API_KEY` (server-only, Vercel). Then pick provider and model for the tasks `guest_menu_qa` (guest filter) and `menu_tags` (owner's tag draft) at `/ai` as platform admin and press **Test**. Switch the module **Guest menu assistant (AI)** on per shop at `/modules` (needs the Pro plan and QR ordering). Without a key, or with the module off, nothing breaks: the guest filter buttons and manual tags work as before. Check cost after a week: the target is under THB 1 per guest session with the small default models.

## 7d. Delivery partner (Grab) — optional, not wired yet (round 6)

| Variable | What |
|---|---|
| `DELIVERY_PARTNER` | `grab` to choose the Grab adapter; anything else = none (no fallback) |
| `GRAB_CLIENT_ID`, `GRAB_CLIENT_SECRET` | the partner credentials Grab issues under a partner agreement (server only, never `VITE_`) |
| `GRAB_BASE_URL`, `GRAB_AUTH_URL` | optional; https only (staging addresses during the test run) |

Nothing calls the adapter yet: when a shop has the agreement, check the endpoint paths and field names against Grab's current partner documentation, run it in Grab's staging environment, then route Grab's pushed orders into `/api/delivery/intake`.

**Fridge sensors** need no variable: each fridge gets its own key on `/fridges` (shown once) and the sensor posts `{"temp_c": 3.6}` to `POST /api/fridge/reading` with `Authorization: Bearer <key>`. **The holding-company feed** needs no variable either: the owner sets the address on `/portal`; pushes go out from `/api/notify/tick` (the scheduler of §8).

## 7c. PMS (Cloudbeds / Mews) — optional, not wired to the till yet
`functions/src/pms.ts` holds two adapters (guests in the house, post a charge) behind one interface. Set `PMS_PROVIDER=cloudbeds` with `CLOUDBEDS_API_KEY`, or `PMS_PROVIDER=mews` with `MEWS_CLIENT_TOKEN` + `MEWS_ACCESS_TOKEN` (server-only Vercel variables, never public). Without them the adapter is "none" — never a fallback. The adapters were written from the providers' public documentation and tested with a fake HTTP client only: **a sandbox run against a real Cloudbeds / Mews account is needed, and the paths and field names re-checked against their current docs, before any resort relies on it.** The resort's own folio (`/folio`) works without any PMS.

**ขั้นตอนขอบัญชีทดสอบ PMS (ภาษาไทย)**
- *Mews:* ใช้สภาพแวดล้อมสาธิตของ Mews ได้ฟรีและเริ่มได้ทันที เปิดหน้า "Getting started" และ "Environments" ในเอกสาร Mews Connector API (docs.mews.com/connector-api) เลือก Demo property แบบ Net หรือ Gross pricing แล้วใช้ ClientToken / AccessToken ที่ Mews ประกาศไว้ในหน้านั้น (โทเคนสาธิตใช้ร่วมกันและจำกัด 200 คำขอต่อ 30 วินาที) ที่อยู่ API สาธิตคือ `https://api.mews-demo.com` ตั้ง `PMS_PROVIDER=mews`, `MEWS_CLIENT_TOKEN`, `MEWS_ACCESS_TOKEN` และ `MEWS_BASE_URL=https://api.mews-demo.com/api/connector/v1` ถ้าต้องการ demo property ของตัวเองหรือใช้งานจริง ต้องผ่านการรับรอง (certification) กับ Mews
- *Cloudbeds:* ไม่มีแซนด์บ็อกซ์ให้สมัครเอง ต้องขอ: (1) กรอกฟอร์ม "Become a Partner" ที่ cloudbeds.com/partner-with-cloudbeds หรือ (2) ขอ sandbox ตามหน้า "Request your sandbox" ที่ developers.cloudbeds.com (อีเมลฝ่ายพาร์ตเนอร์ integrations@cloudbeds.com — ตรวจที่อยู่ล่าสุดในเอกสารก่อนส่ง) ทีมพาร์ตเนอร์ต้องอนุมัติ เมื่อได้บัญชีทดสอบแล้วสร้างคีย์ที่ Cloudbeds → Integrations → API Credentials (คีย์ขึ้นต้น `cbat_` และจะเห็นได้ครั้งเดียว) แล้วตั้ง `PMS_PROVIDER=cloudbeds` กับ `CLOUDBEDS_API_KEY`
- คีย์เก็บใน Vercel เท่านั้น ห้ามใส่ใน git หรือในแชต
