import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { RoomPlan } from './PlanBoard';
import type { RoomPlanItem } from './PlanBoard';

afterEach(cleanup);
const wrap = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);

const room = (id: string, x: number | null): RoomPlanItem => ({
  id,
  name: id.toUpperCase(),
  box: x === null ? null : { x, y: 0, w: 280, h: 180, shape: 'rect', rotation: 0 },
  status: 'free',
  word: 'Free',
});
const ITEMS = [room('r1', 0), room('r2', null), room('r3', 400)];
const ZONES = { r1: 'Floor 1', r2: 'Floor 1', r3: 'Garden' };

const mount = (over: Partial<Parameters<typeof RoomPlan>[0]> = {}) => {
  const onSaveLayout = vi.fn(async () => null);
  const onSaved = vi.fn();
  const onManage = vi.fn();
  wrap(
    <RoomPlan
      label="Rooms"
      viewKey="test-room-view"
      items={ITEMS}
      zones={ZONES}
      onPick={() => undefined}
      canArrange
      onSaveLayout={onSaveLayout}
      onSaved={onSaved}
      onManage={onManage}
      {...over}
    />,
  );
  return { onSaveLayout, onSaved, onManage };
};

describe('RoomPlan: areas / floors and the manage button', () => {
  it('renames an area on every room in it, each keeping (or getting) its spot', async () => {
    const { onSaveLayout, onSaved } = mount();
    await userEvent.click(screen.getByText('Manage areas / floors'));
    expect(screen.getByText('2 rooms')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Rename zone' })[0]!);
    const f = screen.getByLabelText('New zone name');
    await userEvent.clear(f);
    await userEvent.type(f, 'Ground floor');
    await userEvent.click(screen.getByRole('button', { name: 'Save zone name' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [boxes, changes] = onSaveLayout.mock.calls[0] as unknown as [
      Map<string, unknown>,
      Map<string, string>,
    ];
    expect([...changes]).toEqual([
      ['r1', 'Ground floor'],
      ['r2', 'Ground floor'],
    ]);
    expect([...boxes.keys()].sort()).toEqual(['r1', 'r2']); // the unplaced room is sent with the spot it is drawn at
  });

  it('removing an area moves its rooms to "General"', async () => {
    const { onSaveLayout } = mount();
    await userEvent.click(screen.getByText('Manage areas / floors'));
    await userEvent.click(screen.getAllByRole('button', { name: /Remove area/ })[1]!);
    await waitFor(() => expect(onSaveLayout).toHaveBeenCalled());
    const [, changes] = onSaveLayout.mock.calls[0] as unknown as [unknown, Map<string, string>];
    expect([...changes]).toEqual([['r3', '']]);
  });

  it('the manage button takes the person to where rooms are added or removed', async () => {
    const { onManage } = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Add or remove rooms and areas' }));
    expect(onManage).toHaveBeenCalled();
  });

  it('people who may not arrange see who can, and no manage controls', () => {
    mount({ canArrange: false });
    expect(screen.getByText(/owner or a manager \(menu edit right\)/)).toBeTruthy();
    expect(screen.queryByText('Manage areas / floors')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add or remove rooms and areas' })).toBeNull();
  });
});
