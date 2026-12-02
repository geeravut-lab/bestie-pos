const crypto = require('crypto');
const { open } = require('./lib.cjs');
const SECRET = 'bestie-local-jwt-secret-at-least-32-characters-long';
const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sign = (p) => {
  const h = b({ alg: 'HS256', typ: 'JWT' }),
    pl = b(p);
  return `${h}.${pl}.${crypto
    .createHmac('sha256', SECRET)
    .update(h + '.' + pl)
    .digest('base64url')}`;
};
exports.staffPage = async ({ uid: uid0, email, device, viewport }) => {
  const uid = (email && q(`select id from auth.users where email = '${email}'`)) || uid0;
  const o = await open(viewport ? { viewport } : {});
  const exp = 4102444800;
  const token = sign({
    role: 'authenticated',
    aud: 'authenticated',
    sub: uid,
    email,
    iss: 'supabase',
    exp,
  });
  const session = {
    access_token: token,
    refresh_token: 'x',
    token_type: 'bearer',
    expires_in: 9999999,
    expires_at: exp,
    user: {
      id: uid,
      aud: 'authenticated',
      role: 'authenticated',
      email,
      app_metadata: { provider: 'email' },
      user_metadata: {},
      created_at: '2026-01-01T00:00:00Z',
    },
  };
  await o.page.addInitScript(
    ([s, d]) => {
      try {
        localStorage.setItem('sb-127-auth-token', JSON.stringify(s));
        if (d) localStorage.setItem('bestie-device', JSON.stringify(d));
      } catch {}
    },
    [session, device],
  );
  return o;
};
// Devices and accounts are looked up by name in the local demo database (its ids change on every rebuild).
const { execFileSync } = require('child_process');
const q = (sql) =>
  execFileSync(
    'psql',
    ['-h', '/tmp/devpg', '-p', '54998', '-U', 'postgres', '-d', 'demo', '-At', '-F|', '-c', sql],
    {
      encoding: 'utf8',
    },
  ).trim();
exports.q = q;
const dev = (shop, name) => {
  const d = q(
    `select d.id, d.org_id, d.store_id, d.name, d.code, d.role, coalesce(d.station, '') from devices d join stores s on s.id = d.store_id where s.name = '${shop}' and d.name = '${name}'`,
  ).split('|');
  return {
    deviceId: d[0],
    orgId: d[1],
    storeId: d[2],
    name: d[3],
    code: d[4],
    role: d[5],
    reader: false,
    station: d[6] || null,
    posId: null,
  };
};
exports.DEV = {
  get cafe() {
    return dev('Breeze Café', 'Café counter');
  },
  get kitchen() {
    return dev('Island Kitchen', 'Counter 1');
  },
};
