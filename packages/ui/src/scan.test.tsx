import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '@bestie/i18n';
import { ScanButton } from './ScanButton';
import { SAME_CODE_MS, acceptCode, cameraAvailable, nativeIsEnough } from './scanEngine';

const mount = (ui: React.ReactNode) => render(<I18nProvider initialLang="en">{ui}</I18nProvider>);

const stop = vi.fn();
let codes: string[] = [];
let denied = false;

function installCamera() {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => {
        if (denied) throw new DOMException('no', 'NotAllowedError');
        return { getTracks: () => [{ stop }] };
      }),
    },
  });
  // the browser's own detector, good enough (reads QR and Code 128)
  class FakeDetector {
    static getSupportedFormats = async () => ['qr_code', 'code_128', 'ean_13'];
    async detect() {
      const c = codes.shift();
      return c ? [{ rawValue: c }] : [];
    }
  }
  (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = FakeDetector;
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  Object.defineProperty(HTMLMediaElement.prototype, 'readyState', {
    configurable: true,
    get: () => 4,
  });
}

beforeEach(() => {
  codes = [];
  denied = false;
  stop.mockClear();
});
afterEach(() => {
  cleanup();
  delete (navigator as unknown as { mediaDevices?: unknown }).mediaDevices;
  delete (window as unknown as { BarcodeDetector?: unknown }).BarcodeDetector;
  vi.restoreAllMocks();
});

describe('scan rules', () => {
  it('ignores empty codes and the same code seen again a moment later', () => {
    expect(acceptCode('  ', null, 0)).toBe(false);
    expect(acceptCode('ABC1234', null, 0)).toBe(true);
    expect(acceptCode('ABC1234', { code: 'ABC1234', at: 0 }, SAME_CODE_MS - 1)).toBe(false);
    expect(acceptCode('ABC1234', { code: 'ABC1234', at: 0 }, SAME_CODE_MS + 1)).toBe(true);
    expect(acceptCode('XYZ9999', { code: 'ABC1234', at: 0 }, 10)).toBe(true);
  });
  it('uses the browser detector only when it reads QR and Code 128', () => {
    expect(nativeIsEnough(['qr_code', 'code_128', 'ean_13'])).toBe(true);
    expect(nativeIsEnough(['qr_code'])).toBe(false);
    expect(nativeIsEnough([])).toBe(false);
  });
});

describe('<ScanButton>', () => {
  it('shows no button where no camera can be opened (typing still works)', () => {
    expect(cameraAvailable()).toBe(false);
    mount(<ScanButton field="Barcode" onCode={() => {}} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reads one code, hands it over and closes the camera', async () => {
    installCamera();
    const onCode = vi.fn();
    mount(<ScanButton field="Barcode" onCode={onCode} />);
    await userEvent.click(screen.getByRole('button', { name: 'Scan Barcode with the camera' }));
    expect(screen.getByRole('dialog', { name: 'Scan Barcode with the camera' })).toBeTruthy();
    codes = ['8850999220017'];
    await waitFor(() => expect(onCode).toHaveBeenCalledWith('8850999220017'), { timeout: 3000 });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stop).toHaveBeenCalled();
  });

  it('continuous mode keeps the camera open and shows what it read', async () => {
    installCamera();
    const onCode = vi.fn();
    mount(<ScanButton field="Barcode" continuous onCode={onCode} />);
    await userEvent.click(screen.getByRole('button', { name: 'Scan Barcode with the camera' }));
    codes = ['A-1'];
    await waitFor(() => expect(onCode).toHaveBeenCalledWith('A-1'), { timeout: 3000 });
    expect(await screen.findByText('Read: A-1')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Done, close the camera' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a refused camera says so and offers to try again', async () => {
    installCamera();
    denied = true;
    mount(<ScanButton field="QR" onCode={() => {}} />);
    await userEvent.click(screen.getByRole('button', { name: 'Scan QR with the camera' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try the camera again' })).toBeTruthy();
  });
});
