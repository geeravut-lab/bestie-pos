import { LANGS, useI18n } from '@bestie/i18n';
import type { Lang } from '@bestie/i18n';

/**
 * Staff screens: Thai / English as two small buttons. Guest pages pass `langs={GUEST_LANGS}` (six languages): those show one
 * drop-down instead, because six buttons took two rows of a phone screen (owner report 4 Dec 2026).
 */
export function LangSwitch({ langs = LANGS }: { langs?: readonly Lang[] }) {
  const { lang, t, setLang } = useI18n();
  const label: Record<Lang, string> = {
    th: t.langTh,
    en: t.langEn,
    ru: t.langRu,
    he: t.langHe,
    de: t.langDe,
    zh: t.langZh,
  };

  if (langs.length > 2)
    return (
      <label className="lang-select">
        <span aria-hidden="true">🌐</span>
        <span className="visually-hidden">{t.langGroup}</span>
        <select
          className="field"
          value={langs.includes(lang) ? lang : langs[0]}
          onChange={(e) => setLang(e.target.value as Lang)}
        >
          {langs.map((l) => (
            <option key={l} value={l} lang={l}>
              {label[l]}
            </option>
          ))}
        </select>
      </label>
    );

  return (
    <div className="lang-switch" role="group" aria-label={t.langGroup}>
      {langs.map((l) => (
        <button key={l} type="button" lang={l} aria-pressed={l === lang} onClick={() => setLang(l)}>
          {label[l]}
        </button>
      ))}
    </div>
  );
}
