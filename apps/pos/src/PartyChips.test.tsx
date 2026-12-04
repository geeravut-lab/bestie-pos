import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import type { Party } from '@bestie/core';
import { PartyChips } from './PartyChips';

afterEach(cleanup);
const mount = (party: Party | null, gender: boolean, onChange = vi.fn()) => {
  render(
    <I18nProvider initialLang="en">
      <PartyChips idPrefix="t" party={party} gender={gender} onChange={onChange} />
    </I18nProvider>,
  );
  return onChange;
};

describe('party chips on the till', () => {
  it('counts adults and children and picks the kind of party and origin', async () => {
    const onChange = mount({ adults: 2 }, false);
    await userEvent.click(screen.getByRole('button', { name: 'More: Children' }));
    expect(onChange).toHaveBeenLastCalledWith({ adults: 2, children: 1 });
    // the kind of party and the origin are labelled drop-downs (owner order 4 Dec 2026)
    await userEvent.selectOptions(screen.getByLabelText('Kind of party'), 'family');
    expect(onChange).toHaveBeenLastCalledWith({ adults: 2, type: 'family' });
    await userEvent.selectOptions(screen.getByLabelText('Guests from'), 'foreign');
    expect(onChange).toHaveBeenLastCalledWith({ adults: 2, origin: 'foreign' });
    await userEvent.click(screen.getByRole('button', { name: 'Clear the guest details' }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it('shows no gender chips while the shop switch is off', () => {
    mount({ adults: 2 }, false);
    expect(screen.queryByRole('button', { name: 'More: Male' })).toBeNull();
  });

  it('caps gender counts at the people at the table when the switch is on', async () => {
    const onChange = mount({ adults: 2, male: 1, female: 1 }, true);
    expect(screen.getByRole('button', { name: 'More: LGBTQ+' }).hasAttribute('disabled')).toBe(
      true,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Fewer: Male' }));
    expect(onChange).toHaveBeenLastCalledWith({ adults: 2, male: 0, female: 1 });
  });
});
