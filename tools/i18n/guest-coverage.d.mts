export const ROOT: string;
export const GUEST_EXTRA_LANGS: readonly ('ru' | 'he' | 'de' | 'zh')[];
export const SAME_EVERYWHERE: readonly string[];
export function englishDict(): Record<string, string>;
export function guestOverlays(): Record<'ru' | 'he' | 'de' | 'zh', Record<string, string>>;
export function guestSourceFiles(): string[];
export function guestKeys(en?: Record<string, string>): string[];
export function missingGuestKeys(): Record<'ru' | 'he' | 'de' | 'zh', string[]>;
