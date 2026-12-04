import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router';

/**
 * A new page starts at its top (owner report 4 Dec 2026, screen recording: the order screen opened from a floor plan
 * that was scrolled down kept the scroll, so its navy top bar — back, table, search — was off the screen until the
 * person scrolled up). Only a forward move (a tap, a redirect) scrolls; Back / Forward (POP) leaves the browser's own
 * restoring alone. Layers opened over a page (sheets) do not change the path, so they never scroll the page.
 */
export function ScrollToTop() {
  const { pathname } = useLocation();
  const kind = useNavigationType();
  useLayoutEffect(() => {
    if (kind === 'POP') return;
    try {
      window.scrollTo(0, 0);
    } catch {
      /* jsdom / very old browsers */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  return null;
}
