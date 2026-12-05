import { useEffect, useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { LABEL_SIZES, labelSize, localizedName, printableCode, splitQty } from '@bestie/core';
import type { LabelSize, StockUnit } from '@bestie/core';
import { fmt, useI18n } from '@bestie/i18n';
import { BarcodeSvg } from './BarcodeSvg';
import { PrintPortal } from './PrintPortal';
import { tx } from './stockInput';

/**
 * Lot labels (owner order 5 Dec 2026): stuck on the box / bag of each goods in, so the kitchen sees which lot to use first
 * (FIFO by the date received). Printed right after a goods in and from the lots table of an item.
 */
export type LotLabel = {
  /** stable key of the lot */
  id: string;
  /** what the label and the lots table call the lot (`lotRef`) */
  ref: string;
  name: { th: string; en?: string };
  receivedAt: string;
  expiresOn: string | null;
  qtyIn: number;
  unit: StockUnit;
};

const SIZE_KEY = 'bestie-lot-label-size';
const readSize = (): string => {
  try {
    const v = window.localStorage.getItem(SIZE_KEY);
    if (v && LABEL_SIZES.some((s) => s.id === v)) return v;
  } catch {
    /* storage refused: the default below */
  }
  return 'roll-50x30';
};

function Label({ l, shop, lang }: { l: LotLabel; shop: string; lang: 'th' | 'en' }) {
  const { t } = useI18n();
  const locale = lang === 'th' ? 'th-TH' : 'en-GB';
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale, { timeZone: 'Asia/Bangkok', dateStyle: 'medium' }).format(
      new Date(iso),
    );
  const q = splitQty(l.qtyIn, l.unit);
  const code = printableCode(l.ref);
  return (
    <div className="price-label lot-label">
      <span className="price-label-shop">{shop}</span>
      <span className="price-label-name">{localizedName(l.name, lang)}</span>
      <span className="lot-label-date">
        {t.lotLabelReceived} <strong>{day(l.receivedAt)}</strong>
      </span>
      <span className="lot-label-line">
        {l.expiresOn ? (
          <>
            {t.lotLabelExpires} <strong>{day(`${l.expiresOn}T00:00:00+07:00`)}</strong> ·{' '}
          </>
        ) : null}
        {q.value} {tx(t, `stockU_${q.unit}`)}
      </span>
      {code ? <BarcodeSvg code={code} label={fmt(t.labelsBarcodeAlt, { code })} /> : null}
      <span className="price-label-code tabular">{l.ref}</span>
    </div>
  );
}

function Sheet({
  labels,
  copies,
  size,
  shop,
  lang,
}: {
  labels: LotLabel[];
  copies: number;
  size: LabelSize;
  shop: string;
  lang: 'th' | 'en';
}) {
  return (
    <div
      className="label-grid"
      style={
        {
          '--label-w': `${size.widthMm}mm`,
          '--label-h': `${size.heightMm}mm`,
          '--label-cols': size.columns,
        } as React.CSSProperties
      }
    >
      {labels.flatMap((l) =>
        Array.from({ length: copies }, (_, i) => (
          <Label key={`${l.id}-${i}`} l={l} shop={shop} lang={lang} />
        )),
      )}
    </div>
  );
}

export const MAX_LOT_COPIES = 50;

/**
 * Paper + copies for lot labels, and a `print(labels)` that resolves when the browser's print dialog has closed (the
 * button shows its spinner until then). The paper exists in #print-root only while printing.
 */
export function useLotLabels(shop: string, initialCopies = 1) {
  const { lang } = useI18n();
  const [sizeId, setSizeIdState] = useState(readSize);
  const [copies, setCopies] = useState(Math.min(MAX_LOT_COPIES, Math.max(1, initialCopies)));
  const [job, setJob] = useState<LotLabel[] | null>(null);
  const resolve = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!job) return;
    const id = window.setTimeout(() => {
      window.print();
      setJob(null);
      resolve.current?.();
      resolve.current = null;
    }, 80);
    return () => window.clearTimeout(id);
  }, [job]);
  const setSizeId = (v: string) => {
    setSizeIdState(v);
    try {
      window.localStorage.setItem(SIZE_KEY, v);
    } catch {
      /* remembered for this page only */
    }
  };
  const print = (labels: LotLabel[]) =>
    new Promise<void>((done) => {
      if (labels.length === 0) return done();
      resolve.current = done;
      setJob(labels);
    });
  const size = labelSize(sizeId);
  const portal: ReactNode = job ? (
    <PrintPortal
      pageCss={
        size.sheet === 'roll'
          ? `@page { size: ${size.widthMm}mm ${size.heightMm}mm; margin: 0; }`
          : '@page { size: A4; margin: 8mm; }'
      }
    >
      <Sheet
        labels={job}
        copies={copies}
        size={size}
        shop={shop}
        lang={lang === 'th' ? 'th' : 'en'}
      />
    </PrintPortal>
  ) : null;
  return { sizeId, setSizeId, copies, setCopies, print, portal, printing: job !== null };
}

/** The paper and how many labels per lot. */
export function LotLabelOptions({
  sizeId,
  setSizeId,
  copies,
  setCopies,
}: {
  sizeId: string;
  setSizeId: (v: string) => void;
  copies: number;
  setCopies: (n: number) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="lot-label-options">
      <div className="form-row">
        <label className="label" htmlFor={`${id}-size`}>
          {t.labelsSize}
        </label>
        <select
          id={`${id}-size`}
          className="field"
          value={sizeId}
          onChange={(e) => setSizeId(e.target.value)}
        >
          {LABEL_SIZES.map((s) => (
            <option key={s.id} value={s.id}>
              {tx(t, `labelSize_${s.id}`)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label className="label" htmlFor={`${id}-copies`}>
          {t.lotLabelCopies}
        </label>
        <input
          id={`${id}-copies`}
          className="field tabular label-copies"
          type="number"
          min={1}
          max={MAX_LOT_COPIES}
          inputMode="numeric"
          value={copies}
          onChange={(e) =>
            setCopies(
              Math.min(MAX_LOT_COPIES, Math.max(1, Math.trunc(Number(e.target.value)) || 1)),
            )
          }
        />
      </div>
    </div>
  );
}
