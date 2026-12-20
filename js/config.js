export const LIMITS = {
  // batch = how many files can be processed in one go on the Operations page.
  free: { maxMb: 10, history: 2, historyHours: 48, ocrPages: 10, batch: 5 },
  vip: { maxMb: 25, history: 50, historyHours: null, ocrPages: 50, batch: 20 },
};
export const OPS = {
  compress: { label: "Compress", inputs: ["pdf", "docx", "xlsx"] },
  word_to_pdf: { label: "Word to PDF", inputs: ["docx"], out: "pdf" },
  excel_to_pdf: { label: "Excel to PDF", inputs: ["xlsx"], out: "pdf" },
  jpg_to_pdf: { label: "JPG / PNG to PDF", inputs: ["jpg", "jpeg", "png"], out: "pdf" },
  pdf_to_word: { label: "PDF to Word", inputs: ["pdf"], out: "docx" },
  ocr: { label: "OCR (make scanned PDF searchable)", inputs: ["pdf"], out: "pdf" },
  // Recorded by the PDF Editor page (not offered on the Operations page).
  organize_pdf: { label: "PDF page organizer", inputs: ["pdf"], out: "pdf", hidden: true },
  edit_pdf: { label: "PDF editor", inputs: ["pdf"], out: "pdf", hidden: true },
  // Recorded by the PDF Tools page (tools.html). out = the usual result type (a ZIP when there are several files).
  split_pdf: { label: "Split PDF", inputs: ["pdf"], out: "pdf", hidden: true },
  pdf_to_image: { label: "PDF to JPG/PNG", inputs: ["pdf"], out: "zip", hidden: true },
  extract_images: { label: "Extract images", inputs: ["pdf"], out: "zip", hidden: true },
  crop_pdf: { label: "Crop PDF", inputs: ["pdf"], out: "pdf", hidden: true },
  page_numbers: { label: "Add page numbers", inputs: ["pdf"], out: "pdf", hidden: true },
  compare_pdf: { label: "Compare PDFs", inputs: ["pdf"], out: "pdf", hidden: true },
};
export const LEVELS = {
  low: { quality: 0.8, maxDim: 2400, dpi: 200 },
  medium: { quality: 0.6, maxDim: 1600, dpi: 150 },
  high: { quality: 0.45, maxDim: 1100, dpi: 110 },
};
export const OCR_LANGS = {
  eng: "English",
  ara: "Arabic",
  deu: "German",
  "eng+ara": "English + Arabic",
  "eng+deu": "English + German",
};
export const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
export const CATEGORIES = {
  bug: "Bug / something is broken",
  conversion: "Conversion or compression problem",
  account: "Account or login",
  vip: "VIP / payment",
  other: "Other",
};
export const PLANS_SEED = [
  { code: "monthly", name: "VIP Monthly", price_cents: 499, currency: "USD", duration_days: 30, is_active: true },
  { code: "yearly", name: "VIP Yearly", price_cents: 4999, currency: "USD", duration_days: 365, is_active: true },
];
export const ACCESS_MINUTES = 30;
export const REFRESH_DAYS = 7;
export const ROLE_LABEL = { user: "FREE", vip: "VIP", admin: "ADMIN" };

// PDF Editor rules (the server has the same numbers in server/limits.js; a test checks they agree).
export const EDITOR = {
  vipModes: ["draw", "highlight", "underline", "strike", "image", "erase"],
  vipFeatures: ["find_replace"],
  freeChars: 30,
  resetHours: 24,
};
