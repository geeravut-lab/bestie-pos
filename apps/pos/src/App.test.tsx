import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { App, MoreLock } from './App';

afterEach(cleanup);

describe('<App>', () => {
  it('renders the branded shell with the role home, language switch and navigation', () => {
    render(<App />);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy(); // greeting
    expect(screen.getAllByRole('group').length).toBeGreaterThan(0); // language switch + preview chips
    expect(screen.getAllByRole('link').length).toBeGreaterThan(3); // nav + cards
    expect(screen.getAllByRole('img')[0]!.getAttribute('src')).toBeTruthy(); // logo
  });
});

describe('<MoreLock> (the lock control of the phone "More" sheet)', () => {
  const mount = (tillMode: boolean) => {
    const onLock = vi.fn();
    const go = vi.fn();
    render(
      <I18nProvider initialLang="en">
        <MoreLock tillMode={tillMode} onLock={onLock} go={go} />
      </I18nProvider>,
    );
    return { onLock, go };
  };

  it('a device that is set up locks at once', async () => {
    const { onLock, go } = mount(true);
    await userEvent.click(screen.getByRole('button', { name: /Lock \/ switch person/ }));
    expect(onLock).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();
  });

  it('a phone that is not set up as a shop device is sent to Shop devices instead', async () => {
    const { onLock, go } = mount(false);
    await userEvent.click(screen.getByRole('button', { name: /Switch person with a PIN/ }));
    expect(go).toHaveBeenCalledWith('/devices');
    expect(onLock).not.toHaveBeenCalled();
  });
});
