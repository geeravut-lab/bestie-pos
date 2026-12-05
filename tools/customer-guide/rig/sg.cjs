// Staff-guide screenshots: one account per job, viewport per role (tablet / phone / small tablet).
const { execFileSync } = require('child_process');
const {
  chromium,
} = require('/home/user/bestie-pos/node_modules/.pnpm/playwright@1.63.0/node_modules/playwright');
const crypto = require('crypto');
const BASE = 'http://127.0.0.1:54321';
const SECRET = 'bestie-local-jwt-secret-at-least-32-characters-long';
const ORG_Q = () => q("select id from orgs where name = '[DEMO] Island Group'");
const q = (sql) =>
  execFileSync(
    'psql',
    ['-h', '/tmp/devpg', '-p', '54998', '-U', 'postgres', '-d', 'demo', '-At', '-F|', '-c', sql],
    { encoding: 'utf8' },
  ).trim();
const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = (p) => {
  const h = b({ alg: 'HS256', typ: 'JWT' }),
    pl = b(p);
  return `${h}.${pl}.${crypto
    .createHmac('sha256', SECRET)
    .update(h + '.' + pl)
    .digest('base64url')}`;
};
const VP = {
  tablet: { width: 1024, height: 768, dsf: 1.5 },
  phone: { width: 390, height: 844, dsf: 2 },
  mini: { width: 768, height: 1024, dsf: 1.5 },
};
exports.VP = VP;
exports.job = async ({ email, shop, device: devName, vp = 'tablet', pick, pin = true }, fn) => {
  const v = VP[vp];
  const uid = q(`select id from auth.users where email='${email}@bestiedemo.example'`);
  let device = null;
  if (devName) {
    const d = q(
      `select d.id, d.store_id, d.name, d.code, d.role, d.station from devices d join stores s on s.id=d.store_id where s.name='${shop}' and d.name='${devName}'`,
    ).split('|');
    device = {
      deviceId: d[0],
      orgId: ORG_Q(),
      storeId: d[1],
      name: d[2],
      code: d[3],
      role: d[4],
      reader: false,
      station: d[5] || null,
      posId: null,
    };
  }
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    viewport: { width: v.width, height: v.height },
    deviceScaleFactor: v.dsf,
    hasTouch: true,
    locale: 'th-TH',
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 120)));
  const exp = 4102444800;
  const session = {
    access_token: sign({
      role: 'authenticated',
      aud: 'authenticated',
      sub: uid,
      email: email + '@bestiedemo.example',
      iss: 'supabase',
      exp,
    }),
    refresh_token: 'x',
    token_type: 'bearer',
    expires_in: 9999999,
    expires_at: exp,
    user: {
      id: uid,
      aud: 'authenticated',
      role: 'authenticated',
      email: email + '@bestiedemo.example',
      app_metadata: { provider: 'email' },
      user_metadata: {},
      created_at: '2026-01-01T00:00:00Z',
    },
  };
  await page.addInitScript(
    ([s, d]) => {
      try {
        localStorage.setItem('sb-127-auth-token', JSON.stringify(s));
        if (d) localStorage.setItem('bestie-device', JSON.stringify(d));
        localStorage.setItem('bestie-lang', 'th');
      } catch {}
    },
    [session, device],
  );
  const snap = async (name, o = {}) => {
    await page.waitForTimeout(o.wait ?? 700);
    await page.screenshot({ path: `/tmp/cm/sg/${name}.png`, fullPage: !!o.full });
    console.log('shot', name);
  };
  const unlock = async () => {
    if (!pick) return;
    await page.goto(BASE + '/');
    await page.waitForTimeout(2500);
    await page.getByRole('button', { name: pick }).click();
    await page.waitForTimeout(600);
    for (const d of '1234') await page.getByRole('button', { name: d, exact: true }).click();
    await page.getByRole('button', { name: 'เข้าใช้งาน' }).click();
    await page.waitForTimeout(2500);
  };
  const buttons = async () =>
    (
      await page.$$eval('button, a.btn', (els) =>
        els
          .filter((e) => e.offsetParent)
          .map((e) =>
            (e.innerText || e.getAttribute('aria-label') || '')
              .trim()
              .replace(/\s+/g, ' ')
              .slice(0, 36),
          ),
      )
    ).filter(Boolean);
  try {
    await fn({
      page,
      snap,
      unlock,
      buttons,
      go: async (p, w = 2500) => {
        await page.goto(BASE + p);
        await page.waitForTimeout(w);
      },
    });
  } catch (e) {
    console.log('FAIL', email, String(e.message).split('\n')[0].slice(0, 160));
  }
  await browser.close();
};
