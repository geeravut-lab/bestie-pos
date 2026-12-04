import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageContext } from '@bestie/auth';
import { I18nProvider } from '@bestie/i18n';
import { fakeDb } from './fakeDb';
import { PortalFeedPage } from './PortalFeedPage';

afterEach(cleanup);
const ctx = (client: unknown, over: Partial<PageContext> = {}): PageContext => ({
  path: '/portal',
  navigate: () => {},
  client: client as never,
  orgId: 'o1',
  storeId: 's1',
  permissions: [],
  isOwner: true,
  isPlatformAdmin: false,
  ...over,
});
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);

describe('<PortalFeedPage>', () => {
  it('is for the owner only', () => {
    wrap(<PortalFeedPage ctx={ctx(fakeDb({}).client, { isOwner: false })} />);
    expect(screen.getByText('This page is for the business owner.')).toBeTruthy();
  });
  it('saves an https address and shows the new signing secret once', async () => {
    const d = fakeDb(
      {},
      {
        rpc: {
          portal_feed_get: { data: { feed: null, runs: [] } },
          save_portal_feed: { data: { secret: 'whsec_abc' } },
        },
      },
    );
    wrap(<PortalFeedPage ctx={ctx(d.client)} />);
    expect(await screen.findByText('Nothing sent yet.')).toBeTruthy();
    await userEvent.type(
      screen.getByLabelText('The holding company’s address (https://…)'),
      'http://hq.example',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save the settings' }));
    expect(await screen.findByText(/must start with https/)).toBeTruthy();
    expect(d.rpcs.some((r) => r.fn === 'save_portal_feed')).toBe(false);
    await userEvent.clear(screen.getByLabelText('The holding company’s address (https://…)'));
    await userEvent.type(
      screen.getByLabelText('The holding company’s address (https://…)'),
      'https://hq.example.com/in',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save the settings' }));
    await waitFor(() => expect(d.rpcs.some((r) => r.fn === 'save_portal_feed')).toBe(true));
    expect((d.rpcs.find((r) => r.fn === 'save_portal_feed')!.args as { p: unknown }).p).toEqual({
      org_id: 'o1',
      url: 'https://hq.example.com/in',
      days_back: 7,
      active: true,
      rotate: false,
    });
    expect(await screen.findByDisplayValue('whsec_abc')).toBeTruthy();
  });
  it('lists the latest pushes and says when pushing stopped', async () => {
    const d = fakeDb(
      {},
      {
        rpc: {
          portal_feed_get: {
            data: {
              feed: {
                url: 'https://hq.example.com/in',
                active: false,
                days_back: 3,
                fail_count: 20,
              },
              runs: [
                {
                  id: 'r1',
                  store: 'Island Kitchen',
                  day: '2026-12-03',
                  version: 2,
                  status: 'failed',
                  tries: 5,
                  last_status: 500,
                },
              ],
            },
          },
        },
      },
    );
    wrap(<PortalFeedPage ctx={ctx(d.client)} />);
    expect(await screen.findByText('Island Kitchen')).toBeTruthy();
    expect(screen.getByText(/Failed/)).toBeTruthy();
    expect(screen.getByText(/Automatic pushes are stopped/)).toBeTruthy();
  });
  it('downloads the file', async () => {
    const created: Blob[] = [];
    const url = globalThis.URL as unknown as { createObjectURL: unknown; revokeObjectURL: unknown };
    url.createObjectURL = vi.fn((b: Blob) => {
      created.push(b);
      return 'blob:x';
    });
    url.revokeObjectURL = vi.fn();
    const d = fakeDb(
      {},
      {
        rpc: {
          portal_feed_get: { data: { feed: null, runs: [] } },
          portal_export: {
            data: [
              { store_id: 's1', store: 'IK', date: '2026-12-03', version: 1, gross: 100, bills: 1 },
            ],
          },
        },
      },
    );
    wrap(<PortalFeedPage ctx={ctx(d.client)} />);
    await screen.findByText('Nothing sent yet.');
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(await screen.findByText('Downloaded 1 rows.')).toBeTruthy();
    expect(await created[0]!.text()).toContain('2026-12-03,s1,IK,1');
  });
});
