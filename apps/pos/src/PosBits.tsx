import type { ReactNode } from 'react';
import { fmt, useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import { AsyncButton, Spinner } from '@bestie/ui';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';

/** A till screen that needs this tablet to be set up as a device (its code makes order numbers unique). */
export function NeedsDevice({ ctx }: { ctx: PageContext }) {
  const { t } = useI18n();
  return (
    <div className="admin-page">
      <Notice kind="info">{t.posNeedsDevice}</Notice>
      <div className="actions">
        <AsyncButton onClick={() => ctx.navigate('/devices')}>{t.posGoDevices}</AsyncButton>
      </div>
    </div>
  );
}

export function Loading() {
  const { t } = useI18n();
  return (
    <p className="sso-working" role="status">
      <Spinner /> {t.loading}
    </p>
  );
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="admin-page">
      <Notice kind="error">{t.err_load_failed}</Notice>
      <AsyncButton variant="secondary" onClick={onRetry}>
        {t.retry}
      </AsyncButton>
    </div>
  );
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="admin-page">
      <h1>{title}</h1>
      {children}
    </div>
  );
}

/** How long a table has been seated, short: "25 min", "2 h 5 min", "9 d 20 h" (a bill left open for days stays readable). */
export function seatedText(t: Dict, minutes: number): string {
  if (minutes < 60) return fmt(t.tillMinutes, { n: minutes });
  if (minutes < 24 * 60)
    return fmt(t.tillHoursMin, { h: Math.floor(minutes / 60), m: minutes % 60 });
  return fmt(t.tillDaysHours, {
    d: Math.floor(minutes / 1440),
    h: Math.floor((minutes % 1440) / 60),
  });
}
