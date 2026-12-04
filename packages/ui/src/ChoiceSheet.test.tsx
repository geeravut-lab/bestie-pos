import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { ChoiceSheet } from './ChoiceSheet';
import { resetBackLayers } from './useBackClosableSheet';

const OPTIONS = [
  { value: 'a', label: 'Apple' },
  { value: 'b', label: 'Banana' },
  { value: 'c', label: 'Cherry' },
] as const;
type V = (typeof OPTIONS)[number]['value'];

function Harness({
  initial = [],
  max,
  spy,
}: {
  initial?: V[];
  max?: number;
  spy?: (v: V[]) => void;
}) {
  const [value, setValue] = useState<V[]>(initial);
  return (
    <ChoiceSheet<V>
      label="Fruit"
      options={OPTIONS}
      value={value}
      max={max}
      onChange={(v) => {
        spy?.(v);
        setValue(v);
      }}
    />
  );
}
const mount = (props: Parameters<typeof Harness>[0] = {}) =>
  render(
    <I18nProvider initialLang="en">
      <Harness {...props} />
    </I18nProvider>,
  );
const button = () => screen.getByRole('button', { name: /^Fruit/ });
const sheet = () => within(screen.getByRole('dialog', { name: 'Fruit' }));

beforeEach(() => {
  resetBackLayers();
  history.replaceState(null, '', '/page');
});
afterEach(() => cleanup());

describe('<ChoiceSheet>', () => {
  it('opens a sheet; ticks are a draft until Confirm, then the badge, the names and Clear show', async () => {
    const spy = vi.fn();
    mount({ spy });
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    await userEvent.click(button());
    await userEvent.click(sheet().getByRole('button', { name: 'Cherry' }));
    await userEvent.click(sheet().getByRole('button', { name: 'Apple' }));
    expect(sheet().getByRole('button', { name: 'Apple' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(spy).not.toHaveBeenCalled();
    await userEvent.click(sheet().getByRole('button', { name: 'Confirm' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(spy).toHaveBeenLastCalledWith(['a', 'c']); // the list's order, not the tap order
    expect(button().textContent).toContain('2 selected');
    expect(screen.getByText('Apple, Cherry')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(spy).toHaveBeenLastCalledWith([]);
    expect(button().textContent).not.toContain('selected');
  });

  it('closing with ✕ keeps the earlier choice', async () => {
    const spy = vi.fn();
    mount({ initial: ['b'], spy });
    await userEvent.click(button());
    await userEvent.click(sheet().getByRole('button', { name: 'Banana' }));
    await userEvent.click(sheet().getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    expect(button().textContent).toContain('1 selected');
  });

  it('Clear inside the sheet empties only the draft', async () => {
    const spy = vi.fn();
    mount({ initial: ['a', 'b'], spy });
    await userEvent.click(button());
    await userEvent.click(sheet().getByRole('button', { name: 'Clear' }));
    expect(sheet().getByRole('button', { name: 'Apple' }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    expect(spy).not.toHaveBeenCalled();
    await userEvent.click(sheet().getByRole('button', { name: 'Confirm' }));
    expect(spy).toHaveBeenLastCalledWith([]);
  });

  it('the phone’s Back closes only the sheet', async () => {
    mount();
    await userEvent.click(button());
    expect(screen.getByRole('dialog')).toBeTruthy();
    await act(async () => {
      history.back();
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(location.pathname).toBe('/page');
  });

  it('with a maximum, the other chips are greyed once it is reached', async () => {
    mount({ initial: ['a'], max: 2 });
    await userEvent.click(button());
    await userEvent.click(sheet().getByRole('button', { name: 'Banana' }));
    expect((sheet().getByRole('button', { name: 'Cherry' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((sheet().getByRole('button', { name: 'Apple' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});
