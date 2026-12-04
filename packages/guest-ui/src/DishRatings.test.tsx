import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { DishRatings } from './DishRatings';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const mount = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

const route = (o: { lines: unknown; post?: number }) => {
  const sent: unknown[] = [];
  let rated = false;
  const f = vi.fn(async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    if (u.startsWith('/api/guest/dish-rating?'))
      return new Response(
        JSON.stringify(
          rated
            ? {
                enabled: true,
                lines: [{ id: A, name: { th: 'ก', en: 'Pad thai' }, quantity: 2, rated: true }],
              }
            : o.lines,
        ),
      );
    if (u === '/api/guest/dish-rating') {
      sent.push(JSON.parse(String(init?.body)));
      if ((o.post ?? 200) === 200) rated = true;
      return new Response(JSON.stringify({ saved: 1, skipped: 0 }), { status: o.post ?? 200 });
    }
    return new Response('{}');
  });
  return { f, sent };
};

describe('<DishRatings>', () => {
  it('shows nothing when the shop has guest stars off', async () => {
    const { f } = route({ lines: { enabled: false, lines: [] } });
    vi.stubGlobal('fetch', f);
    const { container } = mount(<DishRatings token="t" refresh={0} />);
    await waitFor(() => expect(f).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('lets the guest rate a served dish with a comment, once', async () => {
    const { f, sent } = route({
      lines: {
        enabled: true,
        lines: [
          { id: A, name: { th: 'ก', en: 'Pad thai' }, quantity: 2, rated: false },
          { id: B, name: { th: 'ข', en: 'Thai tea' }, quantity: 1, rated: true },
        ],
      },
    });
    vi.stubGlobal('fetch', f);
    mount(<DishRatings token="tok" refresh={1} />);
    const send = await screen.findByRole('button', { name: 'Send ratings' });
    expect((send as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Rated')).toBeTruthy(); // the tea was rated before
    await userEvent.click(screen.getByRole('button', { name: '4 stars: Pad thai' }));
    await userEvent.type(screen.getByLabelText(/A short comment.*Pad thai/), 'a bit sweet');
    await userEvent.click(send);
    expect(await screen.findByText('Thank you for rating')).toBeTruthy();
    expect(sent[0]).toEqual({
      t: 'tok',
      ratings: [{ line_id: A, rating: 4, comment: 'a bit sweet' }],
    });
    // every dish is rated now: no more stars, no button
    expect(screen.queryByRole('button', { name: 'Send ratings' })).toBeNull();
  });

  it('says so when the table sent too many', async () => {
    const { f } = route({
      lines: { enabled: true, lines: [{ id: A, name: { th: 'ก' }, quantity: 1, rated: false }] },
      post: 429,
    });
    vi.stubGlobal('fetch', f);
    mount(<DishRatings token="tok" refresh={1} />);
    await userEvent.click(await screen.findByRole('button', { name: /^5 stars/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Send ratings' }));
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Too many ratings, please try again later',
    );
  });
});
