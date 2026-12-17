// History rules, in one place. Free users keep their last 2 files for 48 hours; VIP and admin keep their last 50 files.
// The browser has the same numbers in js/config.js (a test checks that they agree).
export const HISTORY = {
  free: { files: 2, hours: 48 },
  vip: { files: 50, hours: null },
};
export const historyFor = (role) => (['vip', 'admin'].includes(role) ? HISTORY.vip : HISTORY.free);
// Failed attempts are only shown for this long, whoever you are.
export const FAILED_HOURS = 48;
