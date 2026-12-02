import type { ReactNode } from 'react';

/** The floor plan's status language, shared by every "map" of the system (tables, karaoke rooms, resort rooms). */
export type BoardStatus = 'free' | 'seated' | 'waiting' | 'served' | 'bill' | 'qr' | 'call' | 'off';

export type BoardItem = {
  id: string;
  name: string;
  status: BoardStatus;
  /** The status in words (never colour alone). */
  word: string;
  /** A short dark label on top (a timer, a guest name). */
  tag?: string | null;
  /** One more line under the word (an amount, a date). */
  sub?: ReactNode;
};

/**
 * Rooms drawn like the floor plan: one tile per room, the same colours and words as the tables. Tapping a tile calls
 * `onPick` (the page scrolls to that room's details). A room that cannot be used is grey and not tappable.
 */
export function RoomBoard({
  label,
  items,
  onPick,
}: {
  label: string;
  items: readonly BoardItem[];
  onPick: (id: string) => void;
}) {
  return (
    <div className="room-board" role="group" aria-label={label}>
      {items.map((x) => (
        <button
          key={x.id}
          type="button"
          className="table-card plan-table room-tile"
          data-status={x.status === 'off' ? undefined : x.status}
          disabled={x.status === 'off'}
          onClick={() => onPick(x.id)}
        >
          <strong>{x.name}</strong>
          {x.tag ? <span className="plan-tag">{x.tag}</span> : null}
          <span className="plan-status">{x.word}</span>
          {x.sub ? <span className="room-sub">{x.sub}</span> : null}
        </button>
      ))}
    </div>
  );
}
