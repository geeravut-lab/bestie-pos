import { useEffect, useRef } from 'react';

/**
 * Back goes back ONE step (owner report 3 Dec 2026, BACK-BUTTON knowledge): every layer opened on top of a page — a
 * bottom sheet, a dialog, a drawer, or a step inside a page such as the kitchen screen's station — reserves one history
 * entry when it opens. The device / browser Back button pops that entry and closes ONLY the top layer, so the person
 * returns to what they saw just before, never straight to the home page. Installed PWAs on iPad / iPhone / Android
 * have no browser chrome, so the system Back gesture is the only way back.
 *
 * Layers stack: each one is numbered in the order it opened; landing on an entry closes every layer opened after it.
 * A layer closed by its own button (✕, backdrop, Esc, "Done") releases its entry with `history.back()` — but only
 * when that entry is still the current one, checked after the click has finished, so a button that closes a sheet
 * AND opens another page in the same tap is never undone. An entry left behind that way is skipped by the next Back.
 */

type Layer = { id: number; close: () => void };

const KEY = 'bestieLayer';
let seq = 0;
const stack: Layer[] = [];
let listening = false;

function layerOf(state: unknown): number | null {
  if (!state || typeof state !== 'object') return null;
  const v = (state as Record<string, unknown>)[KEY];
  return typeof v === 'number' ? v : null;
}

function onPop() {
  const here = layerOf(globalThis.history?.state);
  // every layer opened after the entry we landed on is gone: close them, newest first
  for (let i = stack.length - 1; i >= 0; i--) {
    const l = stack[i]!;
    if (here !== null && l.id <= here) break;
    stack.splice(i, 1);
    l.close();
  }
  // an entry whose layer was closed by a button while another page opened: it shows nothing, step over it
  if (here !== null && !stack.some((l) => l.id === here)) globalThis.history?.back();
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  const top = stack[stack.length - 1];
  if (top) top.close();
}

function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('popstate', onPop);
  window.addEventListener('keydown', onKey);
}

/**
 * A layer the Back button closes. `open` = the layer is showing; `onClose` = hide it (called by Back or Esc).
 * Returns `keepEntry()`: call it right before replacing the current page (`navigate(path, { replace: true })`) so the
 * reserved entry becomes the new page instead of being popped.
 */
export function useBackClosableSheet(
  open: boolean,
  onClose: () => void,
): { keepEntry: () => void } {
  const closeRef = useRef(onClose);
  const kept = useRef(false);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    listen();
    const id = ++seq;
    const layer: Layer = { id, close: () => closeRef.current() };
    kept.current = false;
    const base = history.state && typeof history.state === 'object' ? history.state : {};
    history.pushState({ ...(base as object), [KEY]: id }, '');
    stack.push(layer);
    return () => {
      const at = stack.indexOf(layer);
      if (at < 0) return; // Back already popped it
      stack.splice(at, 1);
      if (kept.current) return;
      // closed by a button: release the entry once the click is done, unless a new page took its place
      setTimeout(() => {
        if (layerOf(history.state) === id) history.back();
      }, 0);
    };
  }, [open]);

  return {
    keepEntry: () => {
      kept.current = true;
    },
  };
}

/** The same hook under the name the pages use: any layer (sheet, dialog, drawer, in-page step). */
export const useBackLayer = useBackClosableSheet;

/** Tests only: forget every open layer. */
export function resetBackLayers(): void {
  stack.length = 0;
}
