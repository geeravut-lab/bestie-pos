import { guestName } from '@bestie/core';
import type { GuestLinePart } from '@bestie/core';
import { useI18n } from '@bestie/i18n';

/**
 * The dishes inside a set line, indented under it (migration 115): each with how many come with the line (the line's quantity ×
 * the part's quantity per set, as the kitchen sees them). No prices. Renders nothing for an ordinary dish.
 */
export function GuestParts({
  parts,
  times = 1,
}: {
  parts?: readonly GuestLinePart[];
  times?: number;
}) {
  const { t, lang } = useI18n();
  if (!parts || parts.length === 0) return null;
  return (
    <span className="guest-parts" role="list" aria-label={t.rlSetParts}>
      {parts.map((p, i) => (
        <span key={i} role="listitem">
          {p.quantity * Math.max(1, times)} × {guestName(p.name, lang)}
        </span>
      ))}
    </span>
  );
}
