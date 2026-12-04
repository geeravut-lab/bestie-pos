// Runs INSIDE Chromium (passed to page.evaluate): measures text and lays the document out on fixed A4 pages, so the
// table of contents knows real page numbers and a diagram is never cut by a page break.
//
// Blocks are the children of #src, in order:
//   data-break="page"  start this block on a new page
//   data-split="rows"  a wrapper holding an optional heading + a <table>: rows are moved one by one, the <thead> is
//                      repeated on every page, a row marked data-keepnext never ends a page
//   data-split="list"  a wrapper holding a heading + <ul>: items are moved one by one (heading stays with the first)
//   anything else      kept whole; when it is taller than a whole page its <svg> is scaled down to fit

/** Height of each text block (HTML at a fixed width) and width of each one-line label. */
export function measure(items) {
  const doc = globalThis.document;
  const box = doc.createElement('div');
  box.style.cssText = 'position:absolute;left:0;top:0;visibility:hidden';
  doc.body.append(box);
  const out = items.map((it) => {
    const d = doc.createElement('div');
    d.className = it.cls;
    if (it.width) d.style.width = it.width + 'px';
    else d.style.cssText = 'display:inline-block;white-space:nowrap';
    d.innerHTML = it.html;
    box.append(d);
    const r = d.getBoundingClientRect();
    d.remove(); // measured: leave the layout, so the next measurement does not lay out every earlier one again
    return { h: Math.ceil(r.height), w: Math.ceil(r.width) };
  });
  box.remove();
  return out;
}

export function paginate() {
  const doc = globalThis.document;
  const src = doc.getElementById('src');
  const out = doc.getElementById('out');
  src.style.display = 'none'; // blocks waiting to be placed are not laid out (they are measured once moved onto a page)
  let body = null;
  const pages = [];
  const newPage = () => {
    // a finished page leaves the layout while the next one is filled (each "does it fit" check would otherwise lay out
    // every page done so far: hours for 300+ pages); all pages come back before the footers are drawn
    if (pages.length) pages[pages.length - 1].style.display = 'none';
    const page = doc.createElement('section');
    page.className = 'page';
    body = doc.createElement('div');
    body.className = 'page-body';
    page.append(body);
    out.append(page);
    pages.push(page);
  };
  const fits = () => body.scrollHeight <= body.clientHeight + 0.5;
  const empty = () => body.children.length === 0;
  newPage();

  const placeWhole = (blk) => {
    body.append(blk);
    if (fits()) return;
    if (body.children.length > 1) {
      blk.remove();
      newPage();
      body.append(blk);
    }
    if (!fits()) {
      // taller than a page on its own: scale its diagram down
      const svg = blk.querySelector('svg.swim');
      if (svg) {
        const w = Number(svg.getAttribute('width'));
        const h = Number(svg.getAttribute('height'));
        const over = body.scrollHeight - body.clientHeight;
        const s = Math.max(0.4, (h - over - 4) / h);
        svg.setAttribute('width', String(Math.floor(w * s)));
        svg.setAttribute('height', String(Math.floor(h * s)));
        blk.dataset.scaled = String(Math.round(s * 100));
      }
    }
  };

  const placeRows = (blk) => {
    const table = blk.querySelector('table');
    const rows = [...table.tBodies[0].rows];
    const shell = (withHead) => {
      const c = blk.cloneNode(true);
      if (!withHead) for (const h of c.querySelectorAll('[data-head]')) h.remove();
      c.querySelector('table').tBodies[0].innerHTML = '';
      return c;
    };
    let cur = shell(true);
    let headed = true;
    body.append(cur);
    let tb = cur.querySelector('table').tBodies[0];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      tb.append(row);
      if (fits()) continue;
      row.remove();
      // keep "keep with next" rows (group headings) with the row after them
      const carry = [];
      // walk up from the last row (the rows are removed only below: reading the same last row again looped for ever)
      for (let j = tb.rows.length - 1; j >= 0 && tb.rows[j].dataset.keepnext; j--)
        carry.unshift(tb.rows[j]);
      // a heading never ends a page with a single row under it: the heading and that row move on together
      if (headed && tb.rows.length - carry.length === 1 && body.children.length > 1)
        carry.unshift(tb.rows[0]);
      for (const c of carry) c.remove();
      const first = tb.rows.length === 0;
      if (first) cur.remove();
      if (first && empty()) {
        // a single row taller than a page: let it overflow rather than loop
        body.append(cur);
        tb.append(...carry, row);
        continue;
      }
      newPage();
      cur = shell(first);
      headed = first;
      body.append(cur);
      tb = cur.querySelector('table').tBodies[0];
      tb.append(...carry, row);
    }
  };

  const placeList = (blk) => {
    const list = blk.querySelector('ul');
    const items = [...list.children];
    const shell = (withHead) => {
      const c = blk.cloneNode(true);
      if (!withHead) for (const h of c.querySelectorAll('[data-head]')) h.remove();
      c.querySelector('ul').innerHTML = '';
      return c;
    };
    let cur = shell(true);
    body.append(cur);
    let ul = cur.querySelector('ul');
    for (const li of items) {
      ul.append(li);
      if (fits()) continue;
      li.remove();
      const first = ul.children.length === 0;
      if (first) cur.remove();
      if (first && empty()) {
        body.append(cur);
        ul.append(li);
        continue;
      }
      newPage();
      cur = shell(first);
      body.append(cur);
      ul = cur.querySelector('ul');
      ul.append(li);
    }
  };

  const all = [...src.children];
  const startedAt = Date.now();
  let done = 0;
  for (const blk of all) {
    if (++done % 25 === 0)
      globalThis.console.log(
        `paginate ${done}/${all.length} blocks, ${pages.length} pages, ${Math.round((Date.now() - startedAt) / 1000)} s`,
      );
    if (blk.dataset.break === 'page' && !empty()) newPage();
    if (blk.dataset.split === 'rows') placeRows(blk);
    else if (blk.dataset.split === 'list') placeList(blk);
    else placeWhole(blk);
  }
  src.remove();
  for (const p of pages) p.style.display = '';

  // footers and page numbers
  const total = pages.length;
  pages.forEach((p, i) => {
    p.dataset.no = String(i + 1);
    p.id = 'page-' + (i + 1);
    const f = doc.createElement('div');
    f.className = 'foot';
    f.innerHTML = `<span>${doc.body.dataset.foot}</span><span>${i + 1} / ${total}</span>`;
    p.append(f);
  });
  for (const el of doc.querySelectorAll('[data-pageof]')) {
    const target = doc.getElementById(el.dataset.pageof);
    const page = target?.closest('.page');
    el.textContent = page ? page.dataset.no : '?';
  }
  const scaled = [...doc.querySelectorAll('[data-scaled]')].map(
    (b) => `${b.dataset.code}:${b.dataset.scaled}%`,
  );
  const overflow = pages
    .filter((p) => {
      const b = p.querySelector('.page-body');
      return b.scrollHeight > b.clientHeight + 1;
    })
    .map((p) => p.dataset.no);
  return { total, scaled, overflow };
}
