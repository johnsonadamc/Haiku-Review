import { countLineSyllables } from '@/lib/syllables';

/**
 * Server-side validation for haiku submissions. The API is the authoritative
 * gate: direct PostgREST inserts by the public anon key are revoked
 * (see supabase/migrations/004_lock_writes.sql), so every write goes through
 * these checks before the service-role client touches the database.
 */

export const LIMITS = {
  line: 100,
  author: 80,
  email: 254,
  placeName: 200,
  city: 120,
  // Data-URI photo cap (~1.1MB). Temporary: photos are still inlined as base64.
  // Once Supabase Storage upload is wired, tighten validatePhotoUrl to bucket-only.
  photo: 1_500_000,
} as const;

export const SYLLABLE_TARGET = [5, 7, 5] as const;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ValidationResult =
  | { ok: true }
  | { ok: false; error: string };

/** Enforce three non-empty lines at 5-7-5, each within the length cap. */
export function validateHaikuLines(lines: [string, string, string]): ValidationResult {
  for (let i = 0; i < 3; i++) {
    const line = (lines[i] ?? '').trim();
    if (!line) return { ok: false, error: `Line ${i + 1} is empty — a haiku needs all three lines.` };
    if (line.length > LIMITS.line) return { ok: false, error: `Line ${i + 1} is too long (max ${LIMITS.line} characters).` };
    const count = countLineSyllables(line);
    if (count !== SYLLABLE_TARGET[i]) {
      return { ok: false, error: `Line ${i + 1} has ${count} syllables, needs ${SYLLABLE_TARGET[i]}.` };
    }
  }
  return { ok: true };
}

export function validateLength(value: unknown, max: number, field: string): ValidationResult {
  if (value == null) return { ok: true };
  if (typeof value !== 'string') return { ok: false, error: `${field} must be text.` };
  if (value.length > max) return { ok: false, error: `${field} is too long (max ${max} characters).` };
  return { ok: true };
}

export function validateEmail(value: unknown): ValidationResult {
  if (value == null || value === '') return { ok: true };
  if (typeof value !== 'string') return { ok: false, error: 'Email must be text.' };
  if (value.length > LIMITS.email) return { ok: false, error: 'Email is too long.' };
  if (!EMAIL_RE.test(value.trim())) return { ok: false, error: 'Email is not a valid address.' };
  return { ok: true };
}

/**
 * photo_url may be: null, a public URL in OUR Supabase Storage bucket, or a
 * bounded base64 image data-URI (the current, pre-Storage mechanism). Arbitrary
 * external URLs are rejected — they invite SSRF, stored-content, and unbounded-size abuse.
 */
export function validatePhotoUrl(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value == null || value === '') return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, error: 'photo_url must be text.' };
  if (value.length > LIMITS.photo) return { ok: false, error: 'Photo is too large.' };

  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
  const storagePrefix = base ? `${base}/storage/v1/object/public/` : null;
  if (storagePrefix && value.startsWith(storagePrefix)) return { ok: true, value };

  if (/^data:image\/(png|jpe?g|webp|gif);base64,/.test(value)) return { ok: true, value };

  return { ok: false, error: 'photo_url must be an uploaded image.' };
}
