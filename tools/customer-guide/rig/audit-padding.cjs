// Finds cards whose text sits too close to the card's edge (owner report 4 Dec 2026). Local rig only.
const { job } = require('./ops-lib.cjs');
const PATHS = (process.env.PATHS || '').split(' ').filter(Boolean);
const MIN = Number(process.env.MIN || 8);
const ACCOUNT = process.env.ACCOUNT || 'owner.demo';
const SHOP = process.env.SHOP || 'Island Kitchen';
const VPN = process.env.VPN || 'tablet';
(async () => {
  const found = [];
  await job(
    { email: ACCOUNT, shop: SHOP, vp: VPN, pick: process.env.PICK },
    async ({ page, go }) => {
      for (const p of PATHS) {
        try {
          await go(p, 2600);
        } catch {
          continue;
        }
        const hits = await page.evaluate((MIN) => {
          const out = [];
          const boxes = [...document.querySelectorAll('body *')].filter((e) => {
            const cs = getComputedStyle(e);
            return (
              (parseFloat(cs.borderRadius) >= 6 ||
                /card|tile|notice|sheet|panel|row|box/.test(e.className.toString())) &&
              !/^(BUTTON|INPUT|SELECT|TEXTAREA|A|IMG|SVG|TD|TH|TR|TABLE|LABEL|SUMMARY|SPAN|STRONG|B|EM|SMALL|CODE|PRE)$/.test(
                e.tagName,
              ) &&
              !e.closest(
                'button, .btn, a, .chip, nav, header, .bottom-bar, .sidebar, details:not([open]) > :not(summary), .table-card',
              )
            );
          });
          for (const el of boxes) {
            if (!el.offsetParent) continue;
            const cs = getComputedStyle(el);
            const framed =
              parseFloat(cs.borderLeftWidth) > 0 ||
              (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
                cs.backgroundColor !== getComputedStyle(el.parentElement).backgroundColor);
            if (!framed) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 40 || r.height < 20) continue;
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            let worst = null;
            while (walker.nextNode()) {
              const t = walker.currentNode;
              if (!t.textContent.trim()) continue;
              const pe = t.parentElement;
              if (!pe || !pe.offsetParent) continue;
              // text inside a nested framed box is that box's business
              let inner = pe.closest(
                'button, .btn, input, select, textarea, table, img, a, .chip, .badge, summary',
              );
              if (inner) continue;
              let own = pe;
              while (own && own !== el && !boxes.includes(own)) own = own.parentElement;
              if (own !== el) continue;
              if (
                getComputedStyle(pe).textOverflow === 'ellipsis' ||
                getComputedStyle(pe).overflow === 'hidden'
              )
                continue;
              const range = document.createRange();
              range.selectNodeContents(t);
              for (const rr of range.getClientRects()) {
                if (rr.width < 2) continue;
                const d = Math.min(
                  rr.left - r.left,
                  r.right - rr.right,
                  rr.top - r.top,
                  r.bottom - rr.bottom,
                );
                if (worst === null || d < worst.d)
                  worst = { d: Math.round(d), text: t.textContent.trim().slice(0, 40) };
              }
            }
            if (worst && worst.d < MIN)
              out.push({ cls: el.className.toString().slice(0, 60), d: worst.d, text: worst.text });
          }
          return out;
        }, MIN);
        for (const h of hits) found.push({ path: p, ...h });
      }
    },
  );
  console.log(JSON.stringify(found));
})();
