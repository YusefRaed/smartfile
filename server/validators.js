// Pure helpers shared by the API and the automated tests (no database access).
import crypto from 'node:crypto';

export const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$/;
export const JOB_OPS = {
  compress: ['pdf', 'docx', 'xlsx'],
  word_to_pdf: ['docx'],
  excel_to_pdf: ['xlsx'],
  jpg_to_pdf: ['jpg', 'jpeg', 'png'],
  pdf_to_word: ['pdf'],
  ocr: ['pdf'],
  organize_pdf: ['pdf'],
  edit_pdf: ['pdf'],
  split_pdf: ['pdf'],
  pdf_to_image: ['pdf'],
  extract_images: ['pdf'],
  crop_pdf: ['pdf'],
  page_numbers: ['pdf'],
  compare_pdf: ['pdf'],
};
export const COMPRESS_LEVELS = ['low', 'medium', 'high'];
export const OCR_LANGS = ['eng', 'ara', 'deu', 'eng+ara', 'eng+deu'];
export const FEEDBACK_CATEGORIES = ['bug', 'conversion', 'account', 'vip', 'other'];
export const PLACEHOLDER_SECRET = 'replace-with-a-long-random-secret';

export function validateEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return { error: 'Enter a valid email address.' };
  return { value: email };
}

export function validatePassword(value) {
  const p = String(value ?? '');
  if (p.length < 8 || p.length > 128 || !/[A-Za-z]/.test(p) || !/[0-9]/.test(p)) {
    return { error: 'Password must be 8 to 128 characters and contain a letter and a number.' };
  }
  return { value: p };
}

// Returns null when the job request is valid, otherwise { status, message }.
export function validateJob({ operation, format, options = {}, size_bytes }, maxMb) {
  if (!JOB_OPS[operation] || !JOB_OPS[operation].includes(format)) return { status: 400, message: 'Invalid file operation.' };
  if (operation === 'compress' && !COMPRESS_LEVELS.includes(options?.level)) return { status: 400, message: 'Invalid compression level.' };
  if (operation === 'ocr' && !OCR_LANGS.includes(options?.language)) return { status: 400, message: 'Invalid OCR language.' };
  const size = Number(size_bytes);
  if (!Number.isFinite(size) || size < 0 || size > maxMb * 1048576) return { status: 413, message: `File exceeds your ${maxMb} MB limit.` };
  return null;
}

// Constant-time string comparison (used for the admin setup key).
export function safeEqual(a, b) {
  const x = crypto.createHash('sha256').update(String(a ?? '')).digest();
  const y = crypto.createHash('sha256').update(String(b ?? '')).digest();
  return crypto.timingSafeEqual(x, y);
}

// Startup configuration check. fatal -> the server must not start; warnings -> printed only.
export function checkSecrets(env) {
  const fatal = [], warnings = [];
  const jwt = env.JWT_SECRET || '';
  if (!jwt) fatal.push('Missing JWT_SECRET environment variable.');
  else if (jwt === PLACEHOLDER_SECRET) fatal.push('JWT_SECRET is still the example value. Generate a real one (openssl rand -base64 48).');
  else if (jwt.length < 32) warnings.push('JWT_SECRET is shorter than 32 characters. Use a longer random value.');
  if (!env.DATABASE_URL) fatal.push('Missing DATABASE_URL environment variable.');
  if (!env.SETUP_KEY) warnings.push('SETUP_KEY is not set: the one-time admin setup page is disabled until you set it.');
  else if (env.SETUP_KEY.length < 8) warnings.push('SETUP_KEY is shorter than 8 characters.');
  return { fatal, warnings };
}

export const setupLimit = (env) => Math.max(1, Math.min(10, Number(env.MAX_SETUP_ADMINS) || 2));
