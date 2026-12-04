import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { DishRateStaff } from './DishRateStaff';

afterEach(cleanup);

const ctx = (
  rpc: ReturnType<typeof vi.fn>,
  permissions: string[] = ['order.create'],
): PageContext => ({
  path: '/order/1',
  navigate: () => {},
  client: { rpc } as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: permissions as PageContext['permissions'],
  isOwner: false,
  isPlatformAdmin: false,
});
const wrap = (c: PageContext) =>
  render(
    <I18nProvider initialLang="en">
      <DishRateStaff ctx={c} lineId="l1" name="Pad thai" />
    </I18nProvider>,
  );

describe('<DishRateStaff>', () => {
  it('is hidden for someone who cannot take orders', () => {
    expect(wrap(ctx(vi.fn(), [])).container.textContent).toBe('');
  });

  it('records the guest’s stars and comment once', async () => {
    const rpc = vi.fn(async () => ({ data: { saved: true }, error: null }));
    wrap(ctx(rpc));
    await userEvent.click(screen.getByRole('button', { name: 'Record the guest’s stars' }));
    const save = screen.getByRole('button', { name: 'Save the rating' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: '2 stars: Pad thai' }));
    await userEvent.type(screen.getByLabelText('What the guest said (optional)'), ' too salty ');
    await userEvent.click(save);
    expect(await screen.findByText('Rating saved')).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith('record_dish_rating', {
      p: { line_id: 'l1', rating: 2, comment: 'too salty' },
    });
  });

  it('says when the dish was already rated, or when it could not save', async () => {
    const dup = vi.fn(async () => ({ data: { saved: false }, error: null }));
    wrap(ctx(dup));
    await userEvent.click(screen.getByRole('button', { name: 'Record the guest’s stars' }));
    await userEvent.click(screen.getByRole('button', { name: '5 stars: Pad thai' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save the rating' }));
    expect(await screen.findByText('This dish is already rated')).toBeTruthy();
    cleanup();
    const bad = vi.fn(async () => ({ data: null, error: { code: '08006' } }));
    wrap(ctx(bad));
    await userEvent.click(screen.getByRole('button', { name: 'Record the guest’s stars' }));
    await userEvent.click(screen.getByRole('button', { name: '3 stars: Pad thai' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save the rating' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Could not save (needs the internet)',
    );
  });
});
