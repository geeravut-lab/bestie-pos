// Vercel Function: GET|POST /api/notify/tick — the scheduled step that (1) writes the daily summary after closing time,
// (2) delivers the LINE queue, (3) tidies old rows. Called by a scheduler with `Authorization: Bearer <CRON_SECRET>`.
// Safe to call as often as every minute: everything it does is idempotent (dedupe keys, claim guard).
import { createHash, timingSafeEqual } from 'node:crypto';
import { readServerEnv } from './env.js';
import { sendGuestReminders, sendTourReminders } from './guest-reminders.js';
import { deliverMarketing, deliverWebhooks } from './growth-deliver.js';
import { deliverPortal } from './portal-deliver.js';
import { postPmsCharges } from './pms-sync.js';
import { lineConfig } from './line-handler.js';
import { callRpc, createSupabaseNotifyStore, deliverQueue } from './notify-deliver.js';
import type { NotifyStore } from './notify-deliver.js';

type Env = Record<string, string | undefined>;
const reply = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

const sameSecret = (a: string, b: string): boolean =>
  timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** Bangkok wall clock of an instant. */
export function bangkokParts(ms: number): { date: string; hour: number } {
  const d = new Date(ms + 7 * 3_600_000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}

/** The business manager looks once in the first quarter of 06:00 Bangkok time (the findings are kept once per day anyway). */
export const tidyHourNow = (ms: number): boolean =>
  bangkokParts(ms).hour === 6 && new Date(ms).getUTCMinutes() < 15;
export const SUMMARY_FROM_HOUR = 21; // the daily summary is written from 21:00 Bangkok time on

export type NotifyDeps = {
  store?: NotifyStore;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

export async function notifyTickResponse(
  request: Request,
  env: Env = process.env,
  deps: NotifyDeps = {},
): Promise<Response> {
  const secret = env.CRON_SECRET?.trim();
  const given = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
  if (!secret || !sameSecret(given, secret)) return reply({ error: 'forbidden' }, 403);
  const f = deps.fetchImpl ?? fetch;
  try {
    const { supabaseUrl, serviceRoleKey } = readServerEnv(env);
    const now = (deps.now ?? Date.now)();
    const { date, hour } = bangkokParts(now);
    let summaries = 0;
    if (hour >= SUMMARY_FROM_HOUR) {
      const n = await callRpc(
        supabaseUrl,
        serviceRoleKey,
        'notify_daily_summary',
        { p_date: date },
        f,
      );
      summaries = typeof n === 'number' ? n : 0;
    }
    // appointments starting within 90 minutes tell the provider's linked staff member (once each)
    const reminded = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      'appointment_reminders',
      { p_minutes: 90 },
      f,
    ).catch(() => 0);
    // an online karaoke booking whose deposit did not arrive in time is released (the room is free again)
    const released = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      'karaoke_release_unpaid',
      {},
      f,
    ).catch(() => 0);
    // an online tour booking whose deposit did not arrive in time is released (its seats are free again)
    const toursReleased = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      'tour_release_unpaid',
      {},
      f,
    ).catch(() => 0);
    // every night that has passed on a stay in the house with a room rate is posted to its folio (safe to repeat)
    const nights = await callRpc(supabaseUrl, serviceRoleKey, 'folio_post_nights_all', {}, f).catch(
      () => 0,
    );
    // room charges of stays linked to the hotel's own system (PMS) are posted there, once each (does nothing without the PMS variables)
    const pmsPosted = await postPmsCharges(env, f);
    // a complaint nobody answered in time tells the managers once; the business manager looks at each shop that has it on (once a day per finding)
    const casesEscalated = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      'service_cases_escalate',
      {},
      f,
    ).catch(() => 0);
    const insights = tidyHourNow(now)
      ? await callRpc(supabaseUrl, serviceRoleKey, 'generate_insights_all', {}, f).catch(() => 0)
      : 0;
    // 06:00: lots about to expire, and on the 5th the monthly stock report is ready (one notice per shop per day)
    const stockNotices = tidyHourNow(now)
      ? await callRpc(supabaseUrl, serviceRoleKey, 'stock_daily_notices', {}, f).catch(() => 0)
      : 0;
    // 06:00: yesterday's P&L against the shop's targets (food cost, a loss, waste above the band) — one notice per shop
    const pnlNotices = tidyHourNow(now)
      ? await callRpc(supabaseUrl, serviceRoleKey, 'pnl_daily_notices', {}, f).catch(() => 0)
      : 0;
    // 06:00: each day's P&L result is frozen once its cut-off has passed (shops with an incentive pool; safe to repeat)
    const pnlFrozen = tidyHourNow(now)
      ? await callRpc(supabaseUrl, serviceRoleKey, 'pnl_freeze_due', {}, f).catch(() => 0)
      : 0;
    // 06:00: a fridge that got fewer readings than it should yesterday tells the managers (once per fridge and day)
    const fridgeMissed = tidyHourNow(now)
      ? await callRpc(supabaseUrl, serviceRoleKey, 'fridge_missed_check', {}, f).catch(() => 0)
      : 0;
    // a fridge alert nobody acknowledged within 30 minutes goes to the owners (once per alert)
    const fridgeEscalated = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      'fridge_escalate',
      {},
      f,
    ).catch(() => 0);
    // a food-safety check nobody filled by its due time + grace tells the managers once (migration 112)
    const fsLate = await callRpc(
      supabaseUrl,
      serviceRoleKey,
      'food_safety_overdue_check',
      {},
      f,
    ).catch(() => 0);
    // 06:00: a maintenance plan that became due tells the managers once per due date
    const eqDue = tidyHourNow(now)
      ? await callRpc(supabaseUrl, serviceRoleKey, 'equipment_due_check', {}, f).catch(() => 0)
      : 0;
    const cfg = lineConfig(env);
    // guests who booked online and left a LINE / e-mail contact get one reminder shortly before the appointment
    const guests = await sendGuestReminders({
      supabaseUrl,
      serviceRoleKey,
      env,
      line: cfg,
      fetchImpl: f,
    }).catch(() => ({ due: 0, sent: 0 }));
    // guests who booked a tour and left a LINE / e-mail contact get one reminder about a day before the trip
    const tourGuests = await sendTourReminders({
      supabaseUrl,
      serviceRoleKey,
      env,
      line: cfg,
      fetchImpl: f,
    }).catch(() => ({ due: 0, sent: 0 }));
    // promotional LINE messages to members who agreed (queued once a day per campaign), and the owners' signed webhooks
    const marketing = await deliverMarketing({
      supabaseUrl,
      serviceRoleKey,
      cfg,
      fetchImpl: f,
    }).catch(() => ({ queued: 0, claimed: 0, sent: 0, failed: 0 }));
    const webhooks = await deliverWebhooks({ supabaseUrl, serviceRoleKey, fetchImpl: f }).catch(
      () => ({ claimed: 0, sent: 0, failed: 0 }),
    );
    // the holding-company portal feed: new versions of closed days (hourly) and the signed pushes that are due (every tick)
    const portal = await deliverPortal({
      supabaseUrl,
      serviceRoleKey,
      snapshot: new Date(now).getUTCMinutes() < 15,
      fetchImpl: f,
    }).catch(() => ({ queued: 0, claimed: 0, sent: 0, failed: 0 }));
    const delivery = cfg
      ? await deliverQueue({
          store: deps.store ?? createSupabaseNotifyStore(supabaseUrl, serviceRoleKey, f),
          cfg,
          fetchImpl: f,
        })
      : null; // LINE not configured yet: the in-app inbox still works, the queue just waits
    // tidy once an hour (minute 0..4 of the first tick); cheap and idempotent either way
    const tidyNow = new Date(now).getUTCMinutes() < 15; // the scheduler may be a few minutes late; the tidy-up is safe to repeat
    const tidied = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'notify_housekeeping', {}, f)
      : null;
    // contacts of finished / cancelled bookings are erased (they exist for the reminder only)
    const contactsErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'guest_contacts_cleanup', {}, f).catch(() => 0)
      : 0;
    // hair photos past their time (or of cancelled bookings) are erased; hourly, so no photo outlives its time by more than an hour
    const photosErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'hair_photos_cleanup', {}, f).catch(() => 0)
      : 0;
    // client photos older than their 12 months are erased
    const clientPhotosErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'client_photos_cleanup', {}, f).catch(() => 0)
      : 0;
    // health forms older than 24 months and passes unused for 36 months are erased (the retention in docs/LEGAL-DRAFTS.md §3)
    const healthErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'health_intakes_cleanup', {}, f).catch(() => 0)
      : 0;
    const passesErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'network_passes_cleanup', {}, f).catch(() => 0)
      : 0;
    // a forgotten clock-out is closed at 16 hours
    const clockClosed = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'timeclock_autoclose', {}, f).catch(() => 0)
      : 0;
    // delivery-note photos of goods in are kept 13 months as the purchase proof, then erased (the goods-in lines stay)
    const receiptPhotosErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'stock_receipt_photos_cleanup', {}, f).catch(
          () => 0,
        )
      : 0;
    // checklist photos and bills of service records are kept 13 months, then erased (the records stay)
    const opsPhotosErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'ops_photos_cleanup', {}, f).catch(() => 0)
      : 0;
    const webhooksErased = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'webhook_cleanup', {}, f).catch(() => 0)
      : 0;
    // audit rows older than the retention (default 5 years) are removed in bulk; nothing else can delete audit rows
    const purged = tidyNow
      ? await callRpc(supabaseUrl, serviceRoleKey, 'audit_purge', {}, f)
      : null;
    return reply({
      summaries,
      reminders: typeof reminded === 'number' ? reminded : 0,
      karaokeReleased: typeof released === 'number' ? released : 0,
      toursReleased: typeof toursReleased === 'number' ? toursReleased : 0,
      folioNights: typeof nights === 'number' ? nights : 0,
      pmsPosted,
      casesEscalated: typeof casesEscalated === 'number' ? casesEscalated : 0,
      insights: typeof insights === 'number' ? insights : 0,
      stockNotices: typeof stockNotices === 'number' ? stockNotices : 0,
      pnlNotices: typeof pnlNotices === 'number' ? pnlNotices : 0,
      pnlFrozen: typeof pnlFrozen === 'number' ? pnlFrozen : 0,
      fridgeMissed: typeof fridgeMissed === 'number' ? fridgeMissed : 0,
      fridgeEscalated: typeof fridgeEscalated === 'number' ? fridgeEscalated : 0,
      foodSafetyLate: typeof fsLate === 'number' ? fsLate : 0,
      equipmentDue: typeof eqDue === 'number' ? eqDue : 0,
      portal,
      guestReminders: guests,
      tourReminders: tourGuests,
      marketing,
      webhooks,
      clockClosed: typeof clockClosed === 'number' ? clockClosed : 0,
      webhooksErased: typeof webhooksErased === 'number' ? webhooksErased : 0,
      clientPhotosErased: typeof clientPhotosErased === 'number' ? clientPhotosErased : 0,
      receiptPhotosErased: typeof receiptPhotosErased === 'number' ? receiptPhotosErased : 0,
      opsPhotosErased: typeof opsPhotosErased === 'number' ? opsPhotosErased : 0,
      hairPhotosErased: typeof photosErased === 'number' ? photosErased : 0,
      guestContactsErased: typeof contactsErased === 'number' ? contactsErased : 0,
      healthFormsErased: typeof healthErased === 'number' ? healthErased : 0,
      passesErased: typeof passesErased === 'number' ? passesErased : 0,
      line: cfg ? 'configured' : 'not_configured',
      delivery,
      tidied: typeof tidied === 'number' ? tidied : 0,
      auditPurged: typeof purged === 'number' ? purged : 0,
    });
  } catch {
    return reply({ error: 'server_error' }, 502);
  }
}
