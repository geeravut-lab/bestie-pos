import type { ReactNode } from 'react';
import { useI18n } from '@bestie/i18n';
import type { Dict } from '@bestie/i18n';
import type { PageContext } from '@bestie/auth';
import { AsyncButton } from '@bestie/ui';

/**
 * One task per lesson, three to six numbered steps (owner order 3 Dec 2026, round 4; the Wongnai Classroom / GPOS manual
 * pattern): first-day lessons for the owner, everyday lessons for the staff, tagged for table service or counter service.
 * The words are the buttons' own words, so a step reads exactly like the screen.
 */
type Lesson = {
  id:
    | 'menu'
    | 'staff'
    | 'device'
    | 'shift'
    | 'table'
    | 'counter'
    | 'cash'
    | 'split'
    | 'void'
    | 'close'
    | 'lock';
  level: 'start' | 'daily';
  tag?: 'full' | 'quick';
  path: string;
};

export const LESSONS: readonly Lesson[] = [
  { id: 'menu', level: 'start', path: '/menu' },
  { id: 'staff', level: 'start', path: '/staff' },
  { id: 'device', level: 'start', path: '/devices' },
  { id: 'shift', level: 'daily', path: '/shift' },
  { id: 'table', level: 'daily', tag: 'full', path: '/tables' },
  { id: 'counter', level: 'daily', tag: 'quick', path: '/sell' },
  { id: 'cash', level: 'daily', path: '/orders' },
  { id: 'split', level: 'daily', tag: 'full', path: '/tables' },
  { id: 'void', level: 'daily', path: '/orders' },
  { id: 'close', level: 'daily', path: '/shift' },
  { id: 'lock', level: 'daily', path: '/' },
];

const titleKey = (id: Lesson['id']) => `help_${id}_title` as keyof Dict;
const stepsKey = (id: Lesson['id']) => `help_${id}_steps` as keyof Dict;

/** `top`: shown under the intro (the till puts its practice-mode card there). */
export function HelpPage({ ctx, top }: { ctx: PageContext; top?: ReactNode }) {
  const { t } = useI18n();
  const levels: { level: Lesson['level']; title: string }[] = [
    { level: 'start', title: t.helpLevelStart },
    { level: 'daily', title: t.helpLevelDaily },
  ];
  return (
    <div className="admin-page help-page">
      <h1>{t.helpTitle}</h1>
      <p className="muted">{t.helpIntro}</p>
      {top}
      {levels.map((l) => (
        <section key={l.level} className="help-level" aria-labelledby={`help-${l.level}`}>
          <h2 id={`help-${l.level}`}>{l.title}</h2>
          {LESSONS.filter((x) => x.level === l.level).map((x) => (
            <details key={x.id} className="card help-lesson">
              <summary>
                <span>{t[titleKey(x.id)]}</span>
                {x.tag ? (
                  <span className="badge">{x.tag === 'full' ? t.helpTagFull : t.helpTagQuick}</span>
                ) : null}
              </summary>
              <ol className="help-steps">
                {t[stepsKey(x.id)].split('\n').map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
              <AsyncButton variant="secondary" onClick={() => ctx.navigate(x.path)}>
                {t.helpOpenPage}
              </AsyncButton>
            </details>
          ))}
        </section>
      ))}
    </div>
  );
}
