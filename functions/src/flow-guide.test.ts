import { describe, expect, it } from 'vitest';
import {
  knownRoutes,
  loadFlows,
  routeExists,
  routesIn,
  validate,
} from '../../tools/flow-guide/validate.mjs';
import type { Flow } from '../../tools/flow-guide/validate.mjs';

// The flow document (docs/SYSTEM-FLOWS.pdf) names real screens and routes: when a route is renamed or a flow is edited,
// this test says which flow must change (tools/flow-guide/README.md).
describe('flow guide', () => {
  it('every flow passes the validator', async () => {
    const { flows, planned } = await loadFlows();
    expect(flows.length).toBeGreaterThan(0);
    const { errors } = validate(flows, planned);
    expect(errors).toEqual([]);
    // reading order: restaurant / café first, then the other business types (vocab.mjs SECTIONS)
    const firstOther = flows.findIndex((f) => !/^R\d/.test(f.code));
    if (firstOther >= 0)
      expect(flows.slice(firstOther).some((f) => /^R\d/.test(f.code))).toBe(false);
  });

  it('knows the routes of the apps', () => {
    const known = knownRoutes();
    for (const r of [
      '/tables',
      '/order/<id>',
      '/t/<token>',
      '/api/stripe/webhook',
      '/queue/display',
    ])
      expect(routeExists(r, known), r).toBe(true);
    expect(routeExists('/no-such-page', known)).toBe(false);
    expect(routesIn('แคชเชียร์ › ผังโต๊ะ /tables · /order/<id>')).toEqual(['/tables', '/order/<id>']);
  });

  it('catches the usual mistakes', () => {
    const bad: Flow = {
      code: 'Z01',
      group: 'g',
      title: 't',
      types: ['restaurant'],
      summary: 's',
      rules: [],
      related: ['Z99'],
      parts: [
        {
          title: '1)',
          nodes: [
            { n: 1, lane: 'waiter', kind: 'start', title: 'a', to: [2] },
            { n: 3, lane: 'nobody', kind: 'decision', title: 'b', to: [[9, 'x'], 1] },
            { n: 4, lane: 'waiter', kind: 'link', title: 'c', flow: 'Z77', to: [1] },
            { n: 5, lane: 'waiter', kind: 'step', title: 'd', screen: 'x /nowhere' },
          ],
        },
      ],
    };
    const text = validate([bad], []).errors.join('\n');
    expect(text).toMatch(/expected 2, got 3/);
    expect(text).toMatch(/unknown lane "nobody"/);
    expect(text).toMatch(/"to" 9 does not exist/);
    expect(text).toMatch(/every exit of a decision needs a label/);
    expect(text).toMatch(/links to unknown flow Z77/);
    expect(text).toMatch(/node 5: no exit/);
    expect(text).toMatch(/route \/nowhere/);
    expect(text).toMatch(/related Z99/);
    expect(text).toMatch(/code letters must be one of/);
  });
});
