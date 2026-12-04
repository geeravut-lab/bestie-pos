import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { OffMenuForm } from './OffMenuForm';

afterEach(cleanup);

describe('off-menu dish on the till (round 4)', () => {
  it('adds a typed dish with its price in satang and the chosen station', async () => {
    const onAdd = vi.fn(async () => {});
    render(
      <I18nProvider initialLang="en">
        <OffMenuForm onAdd={onAdd} />
      </I18nProvider>,
    );
    await userEvent.type(screen.getByLabelText('Dish name'), 'Beef basil, no beans');
    await userEvent.type(screen.getByLabelText('Price per dish (THB)'), '180.50');
    await userEvent.clear(screen.getByLabelText('Quantity'));
    await userEvent.type(screen.getByLabelText('Quantity'), '2');
    await userEvent.selectOptions(screen.getByLabelText('Send to'), 'bar');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the bill' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalled());
    expect(onAdd).toHaveBeenCalledWith({
      name: 'Beef basil, no beans',
      unitPrice: 18050,
      quantity: 2,
      station: 'bar',
      note: '',
    });
  });
  it('refuses a bad price before anything reaches the bill', async () => {
    const onAdd = vi.fn(async () => {});
    render(
      <I18nProvider initialLang="en">
        <OffMenuForm onAdd={onAdd} />
      </I18nProvider>,
    );
    await userEvent.type(screen.getByLabelText('Dish name'), 'Special');
    await userEvent.type(screen.getByLabelText('Price per dish (THB)'), '1.234');
    await userEvent.click(screen.getByRole('button', { name: 'Add to the bill' }));
    expect(await screen.findByText('The price is not valid')).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();
  });
});
