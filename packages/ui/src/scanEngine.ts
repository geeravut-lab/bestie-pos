// Camera scanning for every box that takes a barcode or a QR code (owner order 4 Dec 2026).
// The browser's own BarcodeDetector is used where it reads the common codes (Chrome / Edge on Android, ChromeOS, macOS);
// everywhere else — iPhone / iPad Safari, Firefox, Windows Chrome — the same API comes from the `barcode-detector` ponyfill
// (ZXing compiled to WebAssembly). The .wasm file is served from our own site (never a CDN) and is only downloaded the first
// time somebody opens the camera, so the app's own bundle does not grow.

export const SCAN_FORMATS = [
  'qr_code',
  'code_128',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'code_39',
  'code_93',
  'codabar',
  'itf',
  'data_matrix',
] as const;
export type ScanFormat = (typeof SCAN_FORMATS)[number];

export type ScanDetector = {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue: string; format?: string }[]>;
};
type DetectorCtor = {
  new (o: { formats: string[] }): ScanDetector;
  getSupportedFormats?: () => Promise<string[]>;
};

/** Can this device open a camera at all (a secure page and a browser with getUserMedia)? */
export const cameraAvailable = (): boolean =>
  typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

/** The same code seen again within this many milliseconds is ignored (one item held in front of the camera is one scan). */
export const SAME_CODE_MS = 2500;

/** Pure rule: accept a detected code unless it is empty or the same as the previous one a moment ago. */
export function acceptCode(
  code: string,
  last: { code: string; at: number } | null,
  now: number,
): boolean {
  const c = code.trim();
  if (c === '') return false;
  return !(last && last.code === c && now - last.at < SAME_CODE_MS);
}

/** Use the browser's own detector only when it reads QR and Code 128 (the two codes Bestie prints and receives most). */
export function nativeIsEnough(supported: readonly string[]): boolean {
  return supported.includes('qr_code') && supported.includes('code_128');
}

let ponyfill: Promise<DetectorCtor> | null = null;
async function loadPonyfill(): Promise<DetectorCtor> {
  ponyfill ??= (async () => {
    const [mod, wasm] = await Promise.all([
      import('barcode-detector/ponyfill'),
      import('zxing-wasm/reader/zxing_reader.wasm?url'),
    ]);
    mod.prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) =>
          path.endsWith('.wasm') ? wasm.default : prefix + path,
      },
    });
    return mod.BarcodeDetector as unknown as DetectorCtor;
  })();
  try {
    return await ponyfill;
  } catch (e) {
    ponyfill = null; // a failed download may work next time
    throw e;
  }
}

/** A detector for these formats: the browser's own when it is good enough, else the WebAssembly one. */
export async function makeDetector(
  formats: readonly ScanFormat[] = SCAN_FORMATS,
): Promise<ScanDetector> {
  const native =
    typeof window !== 'undefined'
      ? (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector
      : undefined;
  if (native?.getSupportedFormats) {
    try {
      const supported = await native.getSupportedFormats();
      if (nativeIsEnough(supported)) {
        const want = formats.filter((f) => supported.includes(f));
        return new native({ formats: want.length ? want : ['qr_code'] });
      }
    } catch {
      /* fall through to the WebAssembly reader */
    }
  }
  const Ctor = await loadPonyfill();
  return new Ctor({ formats: [...formats] });
}
