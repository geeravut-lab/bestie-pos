import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { PasswordField } from './components';

afterEach(cleanup);

describe('<PasswordField>', () => {
  it('an eye button shows and hides the password, and says which in its name', async () => {
    render(
      <I18nProvider initialLang="en">
        <PasswordField
          id="pw"
          label="Password"
          value="secret"
          onChange={() => undefined}
          autoComplete="current-password"
        />
      </I18nProvider>,
    );
    const field = screen.getByLabelText('Password') as HTMLInputElement;
    expect(field.type).toBe('password');
    const eye = screen.getByRole('button', { name: 'Show password' });
    expect(eye.textContent).toBe(''); // an icon, no text link
    expect(eye.querySelector('svg')).toBeTruthy();
    await userEvent.click(eye);
    expect(field.type).toBe('text');
    expect(screen.getByRole('button', { name: 'Hide password' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(field.type).toBe('password');
  });
});
