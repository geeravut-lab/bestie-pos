import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StockItem } from '@bestie/core';
import { I18nProvider } from '@bestie/i18n';
import { CountSheet } from './CountSheet';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const items: StockItem[] = [
  {
    id: '1',
    name: { th: 'ข้าวสาร', en: 'Rice' },
    barcode: null,
    unit: 'g',
    quantity: 12500,
    costPer1000: 3200,
    lowAt: 5000,
    active: true,
    yieldBps: 10000,
    reuseBps: 0,
    priceAlertBps: 1000,
  },
  {
    id: '2',
    name: { th: 'น้ำมัน', en: 'Oil' },
    barcode: 'OIL-0001',
    unit: 'ml',
    quantity: 800,
    costPer1000: 5000,
    lowAt: 1000,
    active: true,
    yieldBps: 10000,
    reuseBps: 0,
    priceAlertBps: 1000,
  },
];
const mount = (list = items) =>
  render(
    <I18nProvider initialLang="en">
      <CountSheet items={list} shop="Acme Shop" />
    </I18nProvider>,
  );

/** Press the button and return what was in the print area at the moment the browser printed. */
async function printed(): Promise<HTMLElement> {
  let html = '';
  vi.stubGlobal('print', () => {
    html = document.getElementById('print-root')?.innerHTML ?? '';
  });
  await userEvent.click(screen.getByRole('button', { name: 'Print the count sheet' }));
  await waitFor(() => expect(html).not.toBe(''));
  const paper = document.createElement('div');
  paper.innerHTML = html;
  return paper;
}

describe('<CountSheet>', () => {
  it('builds a paper sheet with every item, what the system holds and empty boxes to write in', async () => {
    mount();
    expect(document.getElementById('print-root')).toBeNull(); // only on paper while printing
    const paper = await printed();
    const rows = [...paper.querySelectorAll('tbody tr')];
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Oil'); // sorted by name
    expect(rows[0]!.textContent).toContain('OIL-0001');
    expect(rows[0]!.textContent).toContain('800 ml');
    expect(rows[1]!.textContent).toContain('12.5 kg');
    expect(paper.textContent).toContain('Acme Shop');
    expect(paper.querySelectorAll('thead th')).toHaveLength(6);
    expect(paper.querySelectorAll('td.write')).toHaveLength(4);
    expect(paper.querySelector('style')?.textContent).toContain('size: A4');
  });

  it('a blind count leaves the system quantity and the difference out', async () => {
    mount();
    await userEvent.click(screen.getByLabelText(/Hide the quantity in the system/));
    const paper = await printed();
    expect(paper.querySelectorAll('thead th')).toHaveLength(4);
    expect(paper.textContent).not.toContain('12.5 kg');
    expect(paper.textContent).not.toContain('800 ml');
  });

  it('the button prints; with no items there is nothing to print', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    mount();
    await userEvent.click(screen.getByRole('button', { name: 'Print the count sheet' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.getElementById('print-root')).toBeNull()); // gone again after printing
    cleanup();
    mount([]);
    expect(screen.getByText('There are no stock items yet.')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Print the count sheet' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
