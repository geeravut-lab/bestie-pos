import { useEffect, useRef, useState } from 'react';
import { fmt, useI18n } from '@bestie/i18n';
import { useBackLayer } from './useBackClosableSheet';
import { SCAN_FORMATS, acceptCode, cameraAvailable, makeDetector } from './scanEngine';
import type { ScanDetector, ScanFormat } from './scanEngine';

/** How often a video frame is read (ms). */
const EVERY_MS = 250;

/**
 * A "Scan" button for a box that takes a barcode or a QR code: it opens the device camera in a sheet, reads the code and hands
 * it to `onCode` (owner order 4 Dec 2026: every barcode / QR box can be filled from the camera). One code closes the sheet;
 * `continuous` keeps it open for a stack of items (the order screen, receiving goods). Shown only where a camera can be opened;
 * typing and a handheld scanner always keep working.
 */
export function ScanButton({
  onCode,
  field,
  continuous = false,
  formats = SCAN_FORMATS,
  className,
}: {
  onCode: (code: string) => void | Promise<void>;
  /** what the box is called (for the button's accessible name and the sheet title) */
  field: string;
  continuous?: boolean;
  formats?: readonly ScanFormat[];
  className?: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!cameraAvailable()) return null;
  return (
    <>
      <button
        type="button"
        className={`btn btn-secondary scan-btn${className ? ` ${className}` : ''}`}
        aria-label={fmt(t.scanFor, { field })}
        title={fmt(t.scanFor, { field })}
        onClick={() => setOpen(true)}
      >
        <span aria-hidden="true">📷</span> {t.scanShort}
      </button>
      {open ? (
        <ScanSheet
          field={field}
          formats={formats}
          continuous={continuous}
          onCode={onCode}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

type SheetState = 'starting' | 'ready' | 'denied' | 'engine';

function ScanSheet({
  field,
  formats,
  continuous,
  onCode,
  onClose,
}: {
  field: string;
  formats: readonly ScanFormat[];
  continuous: boolean;
  onCode: (code: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  useBackLayer(true, onClose);
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<SheetState>('starting');
  const [lastRead, setLastRead] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const onCodeRef = useRef(onCode);
  const closeRef = useRef(onClose);
  useEffect(() => {
    onCodeRef.current = onCode;
    closeRef.current = onClose;
  });

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let alive = true;
    let busy = false;
    let last: { code: string; at: number } | null = null;
    (async () => {
      let detector: ScanDetector;
      try {
        detector = await makeDetector(formats);
      } catch {
        if (alive) setState('engine');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
      } catch {
        if (alive) setState('denied');
        return;
      }
      if (!alive || !video.current) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      video.current.srcObject = stream;
      try {
        await video.current.play();
      } catch {
        /* autoplay of a muted inline video is allowed; a refusal here still shows frames on tap */
      }
      if (alive) setState('ready');
      timer = window.setInterval(async () => {
        const v = video.current;
        if (busy || !v || v.readyState < 2) return;
        busy = true;
        try {
          const found = await detector.detect(v);
          const code = (found[0]?.rawValue ?? '').trim();
          if (alive && acceptCode(code, last, Date.now())) {
            last = { code, at: Date.now() };
            navigator.vibrate?.(60);
            setLastRead(code);
            await onCodeRef.current(code);
            if (!continuous) closeRef.current();
          }
        } catch {
          // one unreadable frame is normal; the next one tries again
        } finally {
          busy = false;
        }
      }, EVERY_MS);
    })();
    return () => {
      alive = false;
      window.clearInterval(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [formats, continuous, attempt]);

  const title = fmt(t.scanFor, { field });
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet scan-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="sheet-close"
            aria-label={t.cameraClose}
            onClick={onClose}
          >
            ✕
          </button>
        </div>
        {state === 'denied' ? (
          <p className="notice notice-error" role="alert">
            {t.cameraDenied}
          </p>
        ) : null}
        {state === 'engine' ? (
          <p className="notice notice-error" role="alert">
            {t.scanEngineFailed}
          </p>
        ) : null}
        {state === 'denied' || state === 'engine' ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setState('starting');
              setAttempt(attempt + 1);
            }}
          >
            {t.scanRetry}
          </button>
        ) : (
          <>
            <div className="scan-view">
              <video ref={video} playsInline muted aria-hidden="true" />
              <span className="scan-frame" aria-hidden="true" />
            </div>
            <p className="muted" role="status">
              {state === 'starting'
                ? t.scanStarting
                : lastRead
                  ? fmt(t.scanLast, { code: lastRead })
                  : t.scanAim}
            </p>
          </>
        )}
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {continuous ? t.scanDone : t.cameraClose}
        </button>
      </div>
    </div>
  );
}
