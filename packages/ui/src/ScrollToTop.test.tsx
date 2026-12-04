import { useEffect } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import type { NavigateFunction } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScrollToTop } from './ScrollToTop';

const ref: { nav: NavigateFunction } = { nav: () => undefined };
function Grab() {
  const nav = useNavigate();
  useEffect(() => {
    ref.nav = nav;
  }, [nav]);
  return null;
}

afterEach(cleanup);

describe('ScrollToTop', () => {
  it('opens a new page at its top, but leaves Back alone', () => {
    const spy = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    render(
      <MemoryRouter initialEntries={['/tables']}>
        <ScrollToTop />
        <Grab />
      </MemoryRouter>,
    );
    spy.mockClear(); // the first page load is a POP
    act(() => {
      void ref.nav('/order/abc');
    });
    expect(spy).toHaveBeenCalledWith(0, 0);
    spy.mockClear();
    act(() => {
      void ref.nav(-1);
    });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
