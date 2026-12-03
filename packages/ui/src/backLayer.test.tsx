import { act, cleanup, render } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  keepLayerForReturn,
  pendingReturn,
  resetBackLayers,
  useBackLayer,
} from './useBackClosableSheet';

/** Wait for the browser's history traversal (jsdom fires popstate asynchronously) and any deferred release. */
const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 30)));

const api: Record<string, (v: boolean) => void> = {};
function Layer({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    api[name] = setOpen;
  }, [name]);
  useBackLayer(open, () => setOpen(false));
  return <p>{open ? `${name}:open` : `${name}:closed`}</p>;
}

beforeEach(async () => {
  for (const k of Object.keys(api)) delete api[k];
  resetBackLayers();
  history.replaceState(null, '', '/page');
});
afterEach(() => cleanup());

describe('Back goes back one step (owner report 3 Dec 2026)', () => {
  it('Back closes only the top layer, then the one under it', async () => {
    const { container } = render(
      <>
        <Layer name="sheet" />
        <Layer name="options" />
      </>,
    );
    const start = history.length;
    act(() => api.sheet!(true));
    act(() => api.options!(true));
    expect(history.length).toBe(start + 2);
    expect(container.textContent).toBe('sheet:openoptions:open');

    act(() => history.back());
    await settle();
    expect(container.textContent).toBe('sheet:openoptions:closed');

    act(() => history.back());
    await settle();
    expect(container.textContent).toBe('sheet:closedoptions:closed');
    expect(location.pathname).toBe('/page');
  });

  it('closing with a button releases the entry, so the next Back leaves the page as usual', async () => {
    const { container } = render(<Layer name="sheet" />);
    act(() => api.sheet!(true));
    expect(history.state?.bestieLayer).toBeTypeOf('number');
    act(() => api.sheet!(false));
    await settle();
    expect(container.textContent).toBe('sheet:closed');
    expect(history.state?.bestieLayer ?? null).toBeNull();
  });

  it('a button that closes the sheet AND opens another page is not undone', async () => {
    render(<Layer name="sheet" />);
    act(() => api.sheet!(true));
    act(() => {
      api.sheet!(false);
      history.pushState({ idx: 9 }, '', '/order/1'); // the router opens the next page in the same tap
    });
    await settle();
    expect(location.pathname).toBe('/order/1');

    // Back from the new page skips the sheet's leftover entry and lands on the page itself
    act(() => history.back());
    await settle();
    await settle();
    expect(location.pathname).toBe('/page');
    expect(history.state?.bestieLayer ?? null).toBeNull();
  });

  it('a layer that opened another page comes back when Back returns to it (table sheet → order screen)', async () => {
    const { container, unmount } = render(<Layer name="sheet" />);
    act(() => api.sheet!(true));
    act(() => {
      keepLayerForReturn({ table: 't3' });
      history.pushState({ idx: 9 }, '', '/order/1'); // the order screen opens
    });
    unmount(); // the floor plan leaves the screen
    await settle();
    expect(location.pathname).toBe('/order/1');

    act(() => history.back());
    await settle();
    // the page lands on the sheet's own entry and is asked to reopen the table
    expect(location.pathname).toBe('/page');
    expect(pendingReturn()).toEqual({ table: 't3' });
    const again = render(<Layer name="sheet" />);
    const start = history.length;
    act(() => api.sheet!(true)); // the reopened sheet takes the same entry again (no extra step)
    expect(history.length).toBe(start);
    expect(pendingReturn()).toBeNull();
    expect(again.container.textContent).toBe('sheet:open');

    act(() => history.back()); // one more Back closes it and stays on the page
    await settle();
    expect(again.container.textContent).toBe('sheet:closed');
    expect(location.pathname).toBe('/page');
    expect(container.textContent).toBe('');
  });
});
