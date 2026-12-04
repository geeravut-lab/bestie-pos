// Fixed vocabularies of the flow document: lanes (who acts), node kinds and business types.
// Lane colours are theme tokens (packages/ui/src/theme.css) or a blend of two tokens; see theme.mjs.

/** Lane id → Thai label and colour recipe. The order here is the column order in every diagram. */
export const LANES = [
  { id: 'guest', label: 'ลูกค้า', color: { token: 'status-qr-line' } },
  { id: 'cashier', label: 'แคชเชียร์', color: { token: 'primary' } },
  { id: 'waiter', label: 'พนักงานเสิร์ฟ', color: { mix: ['primary', 'status-qr-line', 0.5] } },
  { id: 'kitchen', label: 'ครัว / บาร์', color: { mix: ['accent', 'ink', 0.45] } },
  { id: 'manager', label: 'ผู้จัดการ', color: { token: 'gold-ink' } },
  { id: 'owner', label: 'เจ้าของร้าน', color: { token: 'navy' } },
  { id: 'stock', label: 'คนดูแลสต็อก', color: { mix: ['primary', 'gold-ink', 0.5] } },
  { id: 'platform', label: 'ผู้ดูแลแพลตฟอร์ม', color: { mix: ['navy', 'danger-solid', 0.35] } },
  { id: 'system', label: 'ระบบ (อัตโนมัติ)', color: { token: 'muted' } },
  {
    id: 'external',
    label: 'ภายนอก',
    color: { mix: ['status-waiting-line', 'danger-solid', 0.5] },
    hint: 'Stripe, LINE, Grab / LINE MAN, ผู้ให้บริการ AI, ซัพพลายเออร์, เซนเซอร์',
  },
];
export const LANE_IDS = LANES.map((l) => l.id);
export const LANE_BY_ID = Object.fromEntries(LANES.map((l) => [l.id, l]));

/** Node kinds: Thai word shown in the step table, symbol next to the number. */
export const KINDS = {
  start: { word: 'เริ่มต้น', sym: '●' },
  step: { word: 'ขั้นตอน', sym: '▭' },
  decision: { word: 'จุดแยก', sym: '◆' },
  system: { word: 'ระบบทำเอง', sym: '⚙' },
  link: { word: 'ไป flow อื่น', sym: '↗' },
  end: { word: 'จบ', sym: '■' },
};

/** Business types (the profile a shop picks when it is created). */
export const TYPES = [
  { id: 'restaurant', label: 'ร้านอาหาร' },
  { id: 'cafe', label: 'คาเฟ่' },
  { id: 'salon', label: 'ร้านทำผม / เล็บ' },
  { id: 'spa', label: 'นวด / สปา' },
  { id: 'retail', label: 'ร้านค้าปลีก / มินิมาร์ท' },
  { id: 'karaoke', label: 'คาราโอเกะ' },
  { id: 'resort', label: 'รีสอร์ท / ที่พัก' },
  { id: 'tours', label: 'ทัวร์ / เช่า / คลาส' },
];
export const TYPE_IDS = TYPES.map((t) => t.id);

/**
 * Sections of the document, in reading order. A flow belongs to the section of its code's letters (R12 → restaurant /
 * café, SP03 → salon & spa …); the table of contents, the flow order and appendix B follow this list.
 */
export const SECTIONS = [
  { prefix: 'R', label: 'ร้านอาหาร / คาเฟ่', types: ['restaurant', 'cafe'] },
  { prefix: 'SP', label: 'ร้านทำผม / เล็บ และนวด / สปา', types: ['salon', 'spa'] },
  { prefix: 'RT', label: 'ร้านค้าปลีก / มินิมาร์ท', types: ['retail'] },
  { prefix: 'KR', label: 'คาราโอเกะ', types: ['karaoke'] },
  { prefix: 'RS', label: 'รีสอร์ท / ที่พัก', types: ['resort'] },
  { prefix: 'TR', label: 'ทัวร์ / เช่า / คลาส', types: ['tours'] },
];
/** The section index of a flow code (-1 when its letters are not a section). */
export const sectionOf = (code) =>
  SECTIONS.findIndex((s) => s.prefix === String(code).replace(/\d+$/, ''));

/** Resolve every lane's colours from the theme tokens. */
export function laneColors(tokens, mix, contrast) {
  const out = {};
  for (const l of LANES) {
    const c = l.color.token
      ? tokens[l.color.token]
      : mix(tokens[l.color.mix[0]], tokens[l.color.mix[1]], l.color.mix[2]);
    if (!c) throw new Error(`lane ${l.id}: colour token missing in theme.css`);
    const white = tokens.surface;
    out[l.id] = {
      solid: c,
      tint: mix(c, white, 0.93),
      soft: mix(c, white, 0.82),
      text: contrast(c, white) >= 3 ? white : tokens.ink,
    };
  }
  return out;
}
