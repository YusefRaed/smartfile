// Pure helpers for the History rules (what is kept, for how long, and how to say it).
export const planOf = (role) => (role === "vip" || role === "admin" ? "vip" : "free");

// "31 h 20 min", "2 d 3 h", "12 min" or "expired". null when files never expire.
export function timeLeft(createdAt, hours, now = Date.now()) {
  if (!hours) return null;
  const ms = new Date(createdAt).getTime() + hours * 3600000 - now;
  if (!(ms > 0)) return "expired";
  const min = Math.ceil(ms / 60000);
  if (min < 60) return `${min} min`;
  const hr = Math.floor(min / 60);
  return hr >= 72 ? `${Math.floor(hr / 24)} d ${hr % 24} h` : `${hr} h ${min % 60} min`;
}

// One sentence for result cards: where the file went and how long it stays.
export function historySummary(limits) {
  const { history_limit: files, history_hours: hours } = limits;
  return hours
    ? `Saved to History: your last ${files} files are kept for ${hours} hours, then deleted automatically.`
    : `Saved to History: your last ${files} files are kept.`;
}
