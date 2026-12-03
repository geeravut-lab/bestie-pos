import { useState } from 'react';
import { useI18n } from '@bestie/i18n';
import { Notice } from '@bestie/auth';
import type { PageContext } from '@bestie/auth';
import {
  PracticeError,
  endPractice,
  startPractice,
  useDeviceBinding,
  usePractice,
} from '@bestie/offline';
import { AsyncButton } from '@bestie/ui';

/**
 * Practice selling on this device (owner order 3 Dec 2026, round 4). Bills, sends and cash taken in practice never leave
 * the device; ending practice throws them away and puts the receipt numbers back. Back-office pages stay real.
 */
export function PracticeCard({ ctx }: { ctx: PageContext }) {
  const { t } = useI18n();
  const practice = usePractice();
  const binding = useDeviceBinding();
  const [error, setError] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  return (
    <section className="card practice-card" aria-labelledby="practice-title">
      <h2 id="practice-title">{t.practiceTitle}</h2>
      <p className="muted">{practice ? t.practiceRunning : t.practiceIntro}</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      {!binding ? (
        <Notice kind="info">{t.practiceNeedsDevice}</Notice>
      ) : practice ? (
        confirmEnd ? (
          <div className="confirm-box" role="alertdialog" aria-label={t.practiceEnd}>
            <p>{t.practiceEndConfirm}</p>
            <div className="actions">
              <AsyncButton
                variant="danger"
                onClick={async () => {
                  await endPractice();
                  setConfirmEnd(false);
                  ctx.navigate('/');
                }}
              >
                {t.practiceEnd}
              </AsyncButton>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setConfirmEnd(false)}
              >
                {t.menuCancel}
              </button>
            </div>
          </div>
        ) : (
          <div className="actions">
            <AsyncButton onClick={() => ctx.navigate('/sell')}>{t.practiceGoSell}</AsyncButton>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmEnd(true)}>
              {t.practiceEnd}
            </button>
          </div>
        )
      ) : (
        <AsyncButton
          onClick={async () => {
            setError(null);
            try {
              await startPractice();
              ctx.navigate('/sell');
            } catch (e) {
              setError(e instanceof PracticeError ? t.practiceQueueBusy : t.err_save_failed);
            }
          }}
        >
          {t.practiceStart}
        </AsyncButton>
      )}
    </section>
  );
}
