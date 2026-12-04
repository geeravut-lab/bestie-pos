import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { PickOrType } from './PickOrType';

function Harness({ initial = '', seen }: { initial?: string; seen?: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <I18nProvider initialLang="en">
      <label htmlFor="area">Area</label>
      <PickOrType
        id="area"
        value={v}
        options={['Beach', 'Garden', '', 'Beach']}
        emptyLabel="General"
        onChange={(x) => {
          setV(x);
          seen?.(x);
        }}
      />
      <output data-testid="value">{v}</output>
    </I18nProvider>
  );
}

afterEach(cleanup);

describe('PickOrType (pick a name in use or type a new one — no datalist)', () => {
  it('lists the names in use once, plus General and "Type a new name…"', () => {
    render(<Harness />);
    const sel = screen.getByLabelText('Area') as HTMLSelectElement;
    expect([...sel.options].map((o) => o.text)).toEqual([
      'General',
      'Beach',
      'Garden',
      'Type a new name…',
    ]);
    expect(sel.value).toBe('');
    expect(screen.queryByLabelText('New name')).toBeNull();
  });

  it('picking a name in use sets it', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.selectOptions(screen.getByLabelText('Area'), 'Garden');
    expect(screen.getByTestId('value').textContent).toBe('Garden');
  });

  it('"Type a new name…" opens a text box and the typed name is the value', async () => {
    const user = userEvent.setup();
    render(<Harness initial="Beach" />);
    await user.selectOptions(screen.getByLabelText('Area'), 'Type a new name…');
    const box = screen.getByLabelText('New name');
    expect(document.activeElement).toBe(box);
    await user.type(box, '2nd floor');
    expect(screen.getByTestId('value').textContent).toBe('2nd floor');
    // going back to a listed name hides the box again
    await user.selectOptions(screen.getByLabelText('Area'), 'Beach');
    expect(screen.queryByLabelText('New name')).toBeNull();
    expect(screen.getByTestId('value').textContent).toBe('Beach');
  });

  it('a value that is not in the list starts in typing mode', () => {
    render(<Harness initial="Rooftop" />);
    expect((screen.getByLabelText('Area') as HTMLSelectElement).value).not.toBe('Rooftop');
    expect((screen.getByLabelText('New name') as HTMLInputElement).value).toBe('Rooftop');
  });
});
