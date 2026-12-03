import { useI18n } from '@bestie/i18n';
import type { WorkMode } from './nav';

/** Two buttons, "Front of house" and "Back office": which half of the pages the menus and the home page show. */
export function WorkModeSwitch({
  mode,
  onChange,
  className = '',
}: {
  mode: WorkMode;
  onChange: (m: WorkMode) => void;
  className?: string;
}) {
  const { t } = useI18n();
  return (
    <div className={`work-switch ${className}`.trim()} role="group" aria-label={t.workModeLabel}>
      <button type="button" aria-pressed={mode === 'front'} onClick={() => onChange('front')}>
        {t.workFront}
      </button>
      <button type="button" aria-pressed={mode === 'back'} onClick={() => onChange('back')}>
        {t.workBack}
      </button>
    </div>
  );
}
