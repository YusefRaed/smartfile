// History rules, in one place. Free users keep their last 2 files for 48 hours; VIP and admin keep their last 50 files.
// The browser has the same numbers in js/config.js (a test checks that they agree).
export const HISTORY = {
  free: { files: 2, hours: 48 },
  vip: { files: 50, hours: null },
};
export const historyFor = (role) => (['vip', 'admin'].includes(role) ? HISTORY.vip : HISTORY.free);
// Failed attempts are only shown for this long, whoever you are.
export const FAILED_HOURS = 48;

// PDF Editor: tools only VIP and admin can use, and the free "Edit text" allowance.
// Free users may change 30 characters in total (every character deleted, added or spaced counts); the count resets after resetHours (null = never).
// This is a product limit, not a security boundary: the editing itself runs in the browser.
export const EDITOR = {
  vipModes: ['draw', 'highlight', 'underline', 'strike', 'image', 'erase'],
  vipFeatures: ['find_replace'],
  freeChars: 30,
  resetHours: 24,
};
export const editorUnlimited = (role) => ['vip', 'admin'].includes(role);
