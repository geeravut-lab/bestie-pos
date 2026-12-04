// The holding-company portal feed (migration 106), run by the notification tick:
//  (1) once an hour the database recomputes the summary of every closed day of the last N days and queues a push for each NEW
//      version (`portal_feed_tick`);
//  (2) every tick the due pushes go out as HMAC-SHA256 signed POSTs to the address the owner set — the same signature as the
//      integration hub's webhooks (`Bestie-Signature: t=<unix>,v1=<hex of HMAC(secret, "t.body")>`), 5 tries with growing gaps,
//      a feed failing 20 pushes in a row is switched off (`portal_report`).
import { webhookUrlOk } from '../../packages/core/src/growth.js';
import { signWebhook } from './growth-deliver.js';
import { callRpc } from './notify-deliver.js';

const obj = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export type PortalResult = { queued: number; claimed: number; sent: number; failed: number };

export async function deliverPortal(args: {
  supabaseUrl: string;
  serviceRoleKey: string;
  /** recompute and queue new versions (hourly) */
  snapshot: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<PortalResult> {
  const { supabaseUrl, serviceRoleKey } = args;
  const f = args.fetchImpl ?? fetch;
  const now = args.now ?? Date.now;
  const out: PortalResult = { queued: 0, claimed: 0, sent: 0, failed: 0 };
  if (args.snapshot) {
    const q = await callRpc(supabaseUrl, serviceRoleKey, 'portal_feed_tick', {}, f).catch(() => 0);
    out.queued = typeof q === 'number' ? q : 0;
  }
  const raw = await callRpc(supabaseUrl, serviceRoleKey, 'portal_claim', { p_limit: 20 }, f).catch(
    () => [],
  );
  const due = Array.isArray(raw) ? raw.map(obj) : [];
  out.claimed = due.length;
  for (const d of due) {
    const id = str(d.id);
    const url = str(d.url);
    const secret = str(d.secret);
    if (!id || !secret) continue;
    let ok = false;
    let status = 0;
    if (webhookUrlOk(url)) {
      const body = JSON.stringify(d.payload ?? {});
      try {
        const res = await f(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'BestiePOS-Portal/1',
            'Bestie-Event': 'daily.summary',
            'Bestie-Signature': signWebhook(secret, Math.floor(now() / 1000), body),
          },
          body,
          redirect: 'manual', // a redirect could point inside the network: it counts as a failure
          signal: AbortSignal.timeout(8000),
        });
        status = res.status;
        ok = res.status >= 200 && res.status < 300;
      } catch {
        status = 0;
      }
    }
    await callRpc(
      supabaseUrl,
      serviceRoleKey,
      'portal_report',
      { p_id: id, p_ok: ok, p_status: status },
      f,
    ).catch(() => {});
    if (ok) out.sent += 1;
    else out.failed += 1;
  }
  return out;
}
