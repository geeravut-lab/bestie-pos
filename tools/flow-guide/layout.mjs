// Swimlane layout and SVG drawing of ONE part of a flow.
//
// 1. `plan()` decides the columns (lanes used in the part, in vocabulary order), the column width and the text width of
//    every node, so the build can measure the wrapped Thai text in Chromium (real line breaks, real fonts).
// 2. `layout()` places the nodes top-down in node order (a node shares the row of the previous one only when it sits on
//    another lane, neither points at the other and neither is a diamond), then routes every arrow orthogonally:
//    candidate paths through the gaps between rows and the gutters between columns are tried, any path that crosses a
//    box is rejected, and the shortest one with the fewest bends that does not run on top of another arrow wins.
// 3. `svg()` draws columns, arrows, branch-label pills, the nodes (shape per kind) and the numbered circles.
import { LANE_IDS, LANE_BY_ID } from './vocab.mjs';

export const DIAGRAM_W = 700; // px at 96 dpi = the A4 text width (186 mm) minus a hair
const HEAD_H = 26;
const TOP_GAP = 22;
const GAP = 30; // space between rows (arrows and branch labels run here)
const BOTTOM_GAP = 30;
const MARGIN = 12; // box inset inside its column (half a gutter)
const DIAMOND_TEXT = 0.62; // text width inside a diamond, as a share of its width
const TRACKS = [0, -6, 6, -12, 12];

const exitsOf = (n) =>
  (n.to ?? []).map((x) => (Array.isArray(x) ? { n: x[0], label: x[1] } : { n: x }));

/** Columns, widths and the text width of every node (for measuring). */
export function plan(part) {
  const used = new Set(part.nodes.map((n) => n.lane));
  const lanes = LANE_IDS.filter((l) => used.has(l));
  const colW = Math.min(236, Math.floor(DIAGRAM_W / lanes.length));
  const nodes = part.nodes.map((n) => {
    const boxW = colW - 2 * MARGIN;
    const dW = Math.min(colW - 2 * MARGIN, 230);
    const textW =
      n.kind === 'decision'
        ? Math.round(dW * DIAMOND_TEXT)
        : n.kind === 'start' || n.kind === 'end'
          ? boxW - 26
          : boxW - 22;
    return { n: n.n, textW, boxW: n.kind === 'decision' ? dW : boxW };
  });
  return { lanes, colW, nodes };
}

/**
 * Place and route. `textH(n)` = measured height of node n's text block; `labelW(text)` = measured width of a branch label.
 */
export function layout(part, pl, textH, labelW) {
  const { lanes, colW } = pl;
  const width = colW * lanes.length;
  const col = (lane) => lanes.indexOf(lane);
  const byNum = new Map(part.nodes.map((n) => [n.n, n]));
  // an exit into another part of the same flow is not drawn as an arrow: the node gets a small "↳ step N" tag
  const exits = (n) => exitsOf(n).filter((x) => byNum.has(x.n));
  const sizeOf = new Map(pl.nodes.map((x) => [x.n, x]));

  // node sizes
  const boxes = new Map();
  for (const n of part.nodes) {
    const s = sizeOf.get(n.n);
    const th = textH(n.n);
    let h;
    if (n.kind === 'decision') h = Math.max(58, Math.ceil(th / (1 - DIAMOND_TEXT) + 8));
    else if (n.kind === 'start' || n.kind === 'end') h = Math.max(30, th + 14);
    else h = Math.max(30, th + 14);
    boxes.set(n.n, { w: s.boxW, h, th, col: col(n.lane) });
  }

  // rows
  const rowOf = new Map();
  const rows = [];
  part.nodes.forEach((n, i) => {
    const prev = part.nodes[i - 1];
    let r = rows.length;
    if (prev) {
      const pr = rowOf.get(prev.n);
      const linked = exits(prev).some((x) => x.n === n.n) || exits(n).some((x) => x.n === prev.n);
      const inRow = rows[pr];
      const free = !inRow.some((m) => boxes.get(m).col === col(n.lane));
      const preds = part.nodes.filter((m) => exits(m).some((x) => x.n === n.n));
      const predsAbove = preds.every(
        (m) => m.n === prev.n || (rowOf.has(m.n) && rowOf.get(m.n) < pr),
      );
      // a row never holds two nodes that touch each other, nor a node whose only way in is from the side
      const between = inRow.some((m) => {
        const c = boxes.get(m).col;
        const a = Math.min(c, col(n.lane));
        const b = Math.max(c, col(n.lane));
        return inRow.some((o) => o !== m && boxes.get(o).col > a && boxes.get(o).col < b);
      });
      if (
        pr === rows.length - 1 &&
        prev.lane !== n.lane &&
        free &&
        !linked &&
        !between &&
        predsAbove &&
        // only two branches of one decision sit side by side
        preds.some((m) => m.kind === 'decision' && exits(m).some((x) => x.n === prev.n)) &&
        n.kind !== 'decision' &&
        prev.kind !== 'decision'
      )
        r = pr;
    }
    if (r === rows.length) rows.push([]);
    rows[r].push(n.n);
    rowOf.set(n.n, r);
  });

  // y positions
  const rowTop = [];
  const rowH = rows.map((r) => Math.max(...r.map((m) => boxes.get(m).h)));
  let y = HEAD_H + TOP_GAP;
  rows.forEach((_, i) => {
    rowTop.push(y);
    y += rowH[i] + GAP;
  });
  const height = y - GAP + BOTTOM_GAP;
  for (const [num, b] of boxes) {
    const r = rowOf.get(num);
    b.row = r;
    b.cx = b.col * colW + colW / 2;
    b.cy = rowTop[r] + rowH[r] / 2;
    b.x = b.cx - b.w / 2;
    b.y = b.cy - b.h / 2;
  }
  const gapY = (g) =>
    g < 0
      ? HEAD_H + TOP_GAP / 2
      : g >= rows.length - 1
        ? rowTop[g] + rowH[g] + BOTTOM_GAP / 2
        : rowTop[g] + rowH[g] + GAP / 2;
  const gutters = [];
  for (let i = 0; i <= lanes.length; i++) {
    for (const t of TRACKS) {
      const x = i * colW + t + (i === 0 ? 7 : i === lanes.length ? -7 : 0);
      if (x > 2 && x < width - 2) gutters.push({ x, i });
    }
  }

  // routing
  const rects = [...boxes.entries()].map(([num, b]) => ({
    num,
    x1: b.x - 4,
    y1: b.y - 4,
    x2: b.x + b.w + 4,
    y2: b.y + b.h + 4,
  }));
  const placed = []; // segments of arrows already routed
  const edges = [];
  const anchor = (b, side) =>
    side === 'down'
      ? { x: b.cx, y: b.y + b.h }
      : side === 'left'
        ? { x: b.x, y: b.cy }
        : side === 'right'
          ? { x: b.x + b.w, y: b.cy }
          : { x: b.cx, y: b.y };

  const hitsBox = (a, b, skip) =>
    rects.some((r) => {
      if (skip.has(r.num)) return false;
      if (a.x === b.x) {
        const y1 = Math.min(a.y, b.y);
        const y2 = Math.max(a.y, b.y);
        return a.x > r.x1 && a.x < r.x2 && y2 > r.y1 && y1 < r.y2;
      }
      const x1 = Math.min(a.x, b.x);
      const x2 = Math.max(a.x, b.x);
      return a.y > r.y1 && a.y < r.y2 && x2 > r.x1 && x1 < r.x2;
    });

  const cost = (pts, src, dst) => {
    let len = 0;
    let pen = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (a.x !== b.x && a.y !== b.y) return Infinity;
      len += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      const skip = new Set();
      if (i === 0) skip.add(src);
      if (i === pts.length - 2) skip.add(dst);
      // the first / last piece may touch its own node's box only
      if (hitsBox(a, b, skip)) return Infinity;
      for (const s of placed) {
        const shared = s.dst === dst || s.src === src;
        const ov = overlap(a, b, s.a, s.b);
        if (ov > 3 && !shared) pen += 600 + ov * 4;
        // two arrows meeting end to end on one line read as one arrow
        else if (ov > -6 && !shared) pen += 260;
        else if (crosses(a, b, s.a, s.b)) pen += 18;
      }
    }
    return len + (pts.length - 2) * 26 + pen;
  };

  // which side of its node each arrow leaves from: towards the target; a decision may share a side when two of its
  // targets lie the same way (their arrows split further on, each label sits on its own piece)
  const last = lanes.length - 1;
  const exitSides = new Map();
  for (const n of part.nodes) {
    const b = boxes.get(n.n);
    const used = new Set();
    const sides = exits(n).map((x) => {
      const t = boxes.get(x.n);
      if (t.row === b.row) return t.col > b.col ? 'right' : 'left';
      if (n.kind !== 'decision') return 'down';
      let want =
        t.col > b.col
          ? 'right'
          : t.col < b.col
            ? 'left'
            : t.row > b.row
              ? 'down'
              : b.col < last
                ? 'right'
                : 'left';
      if (want === 'down' && used.has('down')) {
        if (b.col < last && !used.has('right')) want = 'right';
      } else if (want !== 'down' && used.has(want) && !used.has('down')) want = 'down';
      used.add(want);
      return want;
    });
    exitSides.set(n.n, sides);
  }

  for (const n of part.nodes) {
    const sb = boxes.get(n.n);
    exits(n).forEach((x, k) => {
      const tb = boxes.get(x.n);
      const side = exitSides.get(n.n)[k];
      const P = anchor(sb, side);
      const cands = [];
      if (tb.row === sb.row) {
        const Q = anchor(tb, tb.col > sb.col ? 'left' : 'right');
        cands.push([P, Q]);
        for (const g of [sb.row, sb.row - 1]) {
          for (const t of TRACKS) {
            const yg = gapY(g) + t;
            const Qt = anchor(tb, g < sb.row ? 'top' : 'down');
            const out =
              side === 'down' ? [P] : [P, { x: P.x + (side === 'right' ? 10 : -10), y: P.y }];
            const last = out[out.length - 1];
            cands.push([...out, { x: last.x, y: yg }, { x: Qt.x, y: yg }, Qt]);
          }
        }
      } else {
        const Q = anchor(tb, 'top');
        const fwd = tb.row > sb.row;
        const arriveGaps = fwd ? range(sb.row, tb.row - 1) : [tb.row - 1];
        if (side === 'down') {
          if (fwd && P.x === Q.x) cands.push([P, Q]);
          if (fwd)
            for (const g of arriveGaps)
              for (const t of TRACKS) {
                const yg = gapY(g) + t;
                cands.push([P, { x: P.x, y: yg }, { x: Q.x, y: yg }, Q]);
              }
          for (const t1 of TRACKS) {
            const y1 = gapY(sb.row) + t1;
            for (const gu of gutters)
              for (const g2 of arriveGaps.slice(-2))
                for (const t2 of [0, -6, 6]) {
                  const y2 = gapY(g2) + t2;
                  if (fwd && y2 <= y1) continue;
                  cands.push([
                    P,
                    { x: P.x, y: y1 },
                    { x: gu.x, y: y1 },
                    { x: gu.x, y: y2 },
                    { x: Q.x, y: y2 },
                    Q,
                  ]);
                }
          }
        } else {
          const dir = side === 'right' ? 1 : -1;
          if (fwd && (Q.x - P.x) * dir > 10) cands.push([P, { x: Q.x, y: P.y }, Q]);
          for (const gu of gutters) {
            if ((gu.x - P.x) * dir < 8) continue;
            for (const g2 of arriveGaps)
              for (const t2 of TRACKS) {
                const y2 = gapY(g2) + t2;
                cands.push([P, { x: gu.x, y: P.y }, { x: gu.x, y: y2 }, { x: Q.x, y: y2 }, Q]);
              }
          }
        }
      }
      let best = null;
      let bestC = Infinity;
      for (const c of cands) {
        const pts = simplify(c);
        const v = cost(pts, n.n, x.n);
        if (v < bestC) {
          bestC = v;
          best = pts;
        }
      }
      if (!best) best = simplify([P, anchor(tb, 'top')]); // should not happen; drawn straight
      for (let i = 0; i < best.length - 1; i++)
        placed.push({ a: best[i], b: best[i + 1], src: n.n, dst: x.n });
      edges.push({ from: n.n, to: x.n, label: x.label, pts: best, ok: bestC < Infinity });
    });
  }

  // branch labels: on the first piece of the arrow, clear of boxes and of other labels
  const labels = [];
  const labelRects = [];
  // what a label must not cover: boxes, and a diamond as a "plus" of two bands (its corners are empty)
  const labelBlocks = [];
  for (const [num, b] of boxes) {
    if (byNum.get(num).kind === 'decision') {
      labelBlocks.push({
        x1: b.x + 2,
        y1: b.cy - b.h * 0.22,
        x2: b.x + b.w - 2,
        y2: b.cy + b.h * 0.22,
      });
      labelBlocks.push({
        x1: b.cx - b.w * 0.22,
        y1: b.y + 2,
        x2: b.cx + b.w * 0.22,
        y2: b.y + b.h - 2,
      });
    } else labelBlocks.push({ x1: b.x - 1, y1: b.y - 1, x2: b.x + b.w + 1, y2: b.y + b.h + 1 });
    const c = numberSpot(byNum.get(num).kind, b);
    labelBlocks.push({ x1: c.x - 10, y1: c.y - 10, x2: c.x + 10, y2: c.y + 10 });
  }
  for (const e of edges) {
    if (!e.label) continue;
    const w = Math.ceil(labelW(e.label)) + 12;
    const h = 15;
    const spots = [];
    const sibling = edges.filter((o) => o !== e && o.from === e.from);
    const sharedSeg = (a, b) =>
      sibling.some((o) =>
        o.pts.some((p, j) => j < o.pts.length - 1 && overlap(a, b, p, o.pts[j + 1]) > 2),
      );
    let firstOwn = 0;
    while (firstOwn < e.pts.length - 2 && sharedSeg(e.pts[firstOwn], e.pts[firstOwn + 1]))
      firstOwn++;
    for (let i = firstOwn; i < e.pts.length - 1; i++) {
      const a = e.pts[i];
      const b = e.pts[i + 1];
      if (a.y === b.y) {
        const dir = b.x > a.x ? 1 : -1;
        for (const d of [8, 24, 44]) {
          const cx = a.x + dir * (d + w / 2);
          if ((b.x - cx) * dir < w / 2 - 4) continue;
          spots.push({ cx, cy: a.y - h / 2 - 2 }, { cx, cy: a.y + h / 2 + 2 });
        }
      } else {
        const dir = b.y > a.y ? 1 : -1;
        for (const d of [6, 20, 34]) {
          const cy = a.y + dir * (d + h / 2);
          if ((b.y - cy) * dir < h / 2) continue;
          spots.push({ cx: a.x + w / 2 + 5, cy }, { cx: a.x - w / 2 - 5, cy });
        }
      }
    }
    if (spots.length === 0) {
      const a = e.pts[0];
      spots.push({ cx: a.x + w / 2 + 5, cy: a.y + h / 2 + 4 });
    }
    const free = (s) => {
      const r = { x1: s.cx - w / 2, y1: s.cy - h / 2, x2: s.cx + w / 2, y2: s.cy + h / 2 };
      if (r.x1 < 1 || r.x2 > width - 1) return false;
      if (labelBlocks.some((b) => r.x2 > b.x1 && r.x1 < b.x2 && r.y2 > b.y1 && r.y1 < b.y2))
        return false;
      return !labelRects.some((b) => r.x2 > b.x1 && r.x1 < b.x2 && r.y2 > b.y1 && r.y1 < b.y2);
    };
    const s = spots.find(free) ?? spots[0];
    labelRects.push({ x1: s.cx - w / 2, y1: s.cy - h / 2, x2: s.cx + w / 2, y2: s.cy + h / 2 });
    labels.push({ text: e.label, x: s.cx - w / 2, y: s.cy - h / 2, w, h });
  }

  // exits into another part: a tag under the node naming the step it continues at
  const jumps = [];
  for (const n of part.nodes) {
    const away = exitsOf(n).filter((x) => !byNum.has(x.n));
    if (!away.length) continue;
    const b = boxes.get(n.n);
    const text = `↳ ${away.map((x) => x.n).join(', ')}`;
    const w = labelW(text) + 12;
    jumps.push({ text, x: b.cx - w / 2, y: b.y + b.h + 3, w, h: 15 });
  }

  return {
    lanes,
    colW,
    width,
    height,
    boxes,
    edges,
    labels,
    jumps,
    byNum,
    unrouted: edges.filter((e) => !e.ok).length,
  };
}

/** Where the numbered circle of a node sits (top-left corner; on a diamond, on its upper-left edge). */
const numberSpot = (kind, b) =>
  kind === 'decision'
    ? { x: b.cx - b.w / 2 + b.w * 0.18, y: b.y + b.h * 0.16 }
    : { x: b.x + 1, y: b.y + 1 };

const range = (a, b) => {
  const out = [];
  for (let i = a; i <= b; i++) out.push(i);
  return out;
};

function simplify(pts) {
  const out = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && last.x === p.x && last.y === p.y) continue;
    out.push({ x: Math.round(p.x * 2) / 2, y: Math.round(p.y * 2) / 2 });
  }
  // drop middle points on a straight line
  for (let i = out.length - 2; i > 0; i--) {
    const a = out[i - 1];
    const b = out[i];
    const c = out[i + 1];
    if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) out.splice(i, 1);
  }
  return out;
}

function overlap(a, b, c, d) {
  if (a.x === b.x && c.x === d.x && Math.abs(a.x - c.x) < 2) {
    const lo = Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y));
    const hi = Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y));
    return hi - lo;
  }
  if (a.y === b.y && c.y === d.y && Math.abs(a.y - c.y) < 2) {
    const lo = Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x));
    const hi = Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x));
    return hi - lo;
  }
  return -Infinity;
}

function crosses(a, b, c, d) {
  const h1 = a.y === b.y;
  const h2 = c.y === d.y;
  if (h1 === h2) return false;
  const [H, V] = h1
    ? [
        [a, b],
        [c, d],
      ]
    : [
        [c, d],
        [a, b],
      ];
  const x = V[0].x;
  const y = H[0].y;
  return (
    x > Math.min(H[0].x, H[1].x) + 1 &&
    x < Math.max(H[0].x, H[1].x) - 1 &&
    y > Math.min(V[0].y, V[1].y) + 1 &&
    y < Math.max(V[0].y, V[1].y) - 1
  );
}

const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Draw the laid-out part. `nodeHtml(node)` = the inner HTML of a node's text block; `colors` = lane colours; `tk` = tokens. */
export function svg(L, nodeHtml, colors, tk) {
  const { lanes, colW, width, height, boxes, edges, labels, jumps = [], byNum } = L;
  const o = [];
  o.push(
    `<svg class="swim" xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img">`,
  );
  o.push(
    `<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${tk.ink}"/></marker></defs>`,
  );
  lanes.forEach((l, i) => {
    const c = colors[l];
    o.push(`<rect x="${i * colW}" y="0" width="${colW}" height="${height}" fill="${c.tint}"/>`);
    o.push(`<rect x="${i * colW}" y="0" width="${colW}" height="${26}" fill="${c.solid}"/>`);
    o.push(
      `<text x="${i * colW + colW / 2}" y="17" text-anchor="middle" class="lh" fill="${c.text}">${esc(LANE_BY_ID[l].label)}</text>`,
    );
    if (i > 0)
      o.push(
        `<line x1="${i * colW}" y1="0" x2="${i * colW}" y2="${height}" stroke="${tk.surface}" stroke-width="2"/>`,
      );
  });
  for (const e of edges) {
    const d = e.pts.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ');
    o.push(
      `<path d="${d}" fill="none" stroke="${tk.ink}" stroke-opacity="0.78" stroke-width="1.3" marker-end="url(#ah)"/>`,
    );
  }
  for (const lb of labels) {
    o.push(
      `<rect x="${lb.x}" y="${lb.y}" width="${lb.w}" height="${lb.h}" rx="7.5" fill="${tk.surface}" stroke="${tk['danger-fg']}" stroke-width="0.8"/>`,
      `<text x="${lb.x + lb.w / 2}" y="${lb.y + 10.6}" text-anchor="middle" class="lb" fill="${tk['danger-fg']}">${esc(lb.text)}</text>`,
    );
  }
  for (const j of jumps) {
    o.push(
      `<rect x="${j.x}" y="${j.y}" width="${j.w}" height="${j.h}" rx="7.5" fill="${tk.surface}" stroke="${tk.primary}" stroke-width="0.8"/>`,
      `<text x="${j.x + j.w / 2}" y="${j.y + 10.6}" text-anchor="middle" class="lb" fill="${tk.primary}">${esc(j.text)}</text>`,
    );
  }
  for (const [num, b] of boxes) {
    const n = byNum.get(num);
    const c = colors[n.lane];
    const { x, y, w, h } = b;
    if (n.kind === 'decision') {
      o.push(
        `<polygon points="${b.cx},${y} ${x + w},${b.cy} ${b.cx},${y + h} ${x},${b.cy}" fill="${tk['warning-bg']}" stroke="${tk['gold-ink']}" stroke-width="1.3"/>`,
      );
    } else if (n.kind === 'start' || n.kind === 'end') {
      const fill = n.kind === 'start' ? tk['success-bg'] : tk['danger-bg'];
      const line = n.kind === 'start' ? tk.primary : tk['danger-fg'];
      o.push(
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}" stroke="${line}" stroke-width="1.2"/>`,
        `<path d="M${x + h / 2},${y} A${h / 2},${h / 2} 0 0 0 ${x + h / 2},${y + h}" fill="none" stroke="${c.solid}" stroke-width="5"/>`,
      );
    } else if (n.kind === 'system') {
      o.push(
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="${tk['disabled-bg']}" stroke="${tk.muted}" stroke-width="1" stroke-dasharray="4 3"/>`,
      );
    } else if (n.kind === 'link') {
      o.push(
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="${tk.surface}" stroke="${c.solid}" stroke-width="1.2"/>`,
        `<rect x="${x + 3}" y="${y + 3}" width="${w - 6}" height="${h - 6}" rx="3" fill="none" stroke="${c.solid}" stroke-width="0.9"/>`,
      );
    } else {
      o.push(
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="${tk.surface}" stroke="${c.solid}" stroke-opacity="0.7" stroke-width="1"/>`,
        `<rect x="${x}" y="${y}" width="5" height="${h}" rx="2" fill="${c.solid}"/>`,
      );
    }
    const tw =
      n.kind === 'decision'
        ? Math.round(w * DIAMOND_TEXT)
        : n.kind === 'start' || n.kind === 'end'
          ? w - 26
          : w - 22;
    const tx = b.cx - tw / 2 + (n.kind === 'step' ? 2 : 0);
    const ty = b.cy - b.th / 2;
    o.push(
      `<foreignObject x="${tx}" y="${ty}" width="${tw}" height="${b.th + 2}"><div xmlns="http://www.w3.org/1999/xhtml" class="nt k-${n.kind}">${nodeHtml(n)}</div></foreignObject>`,
    );
    const nc = n.lane === 'system' ? tk.muted : c.solid;
    const { x: ccx, y: ccy } = numberSpot(n.kind, b);
    o.push(
      `<circle cx="${ccx}" cy="${ccy}" r="8.5" fill="${nc}" stroke="${tk.surface}" stroke-width="1.2"/>`,
      `<text x="${ccx}" y="${ccy + 3.2}" text-anchor="middle" class="nc" fill="${tk.surface}">${num}</text>`,
    );
  }
  o.push('</svg>');
  return o.join('');
}
