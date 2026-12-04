import { describe, expect, it } from 'vitest';
import {
  englishDict,
  guestKeys,
  guestOverlays as readOverlays,
  missingGuestKeys,
} from '../../../tools/i18n/guest-coverage.mjs';
import { dict } from './dict';
import { guestOverlays } from './guest-langs';

// Every string a guest page can show must exist in Russian, Hebrew, German and Chinese, so a guest never meets an English
// fallback. The guest keys are found in the guest pages' source by tools/i18n/guest-coverage.mjs (run it to see what is missing).
describe('guest language coverage', () => {
  it('reads the same dictionary the app uses', () => {
    expect(Object.keys(englishDict()).sort()).toEqual(Object.keys(dict.en).sort());
    expect(readOverlays()).toEqual(guestOverlays);
  });

  it('finds the guest keys in the guest pages', () => {
    const keys = guestKeys();
    expect(keys.length).toBeGreaterThan(300);
    // direct use, a Record<…, keyof Dict> map, and a template-literal prefix
    expect(keys).toEqual(
      expect.arrayContaining(['gsCart', 'niCatFood', 'gsStep_ready', 'langGroup']),
    );
  });

  it('has every guest key translated in ru, he, de and zh', () => {
    expect(missingGuestKeys()).toEqual({ ru: [], he: [], de: [], zh: [] });
  });
});
