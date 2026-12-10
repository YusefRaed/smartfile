// Pure page-list operations used by the PDF page organizer (no DOM, easy to unit test).
// A page entry is { key, src, rotation }: src is the 0-based page of the original file, rotation is 0/90/180/270.
let seq = 0;
export const nextKey = () => ++seq;

export const createPages = (count) => Array.from({ length: Math.max(0, count) }, (_, src) => ({ key: nextKey(), src, rotation: 0 }));

const inRange = (list, i) => Number.isInteger(i) && i >= 0 && i < list.length;

export function movePage(list, from, to) {
  if (!inRange(list, from) || !Number.isInteger(to)) return list;
  const target = Math.max(0, Math.min(list.length - 1, to));
  if (from === target) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item);
  return next;
}

export function duplicatePage(list, i) {
  if (!inRange(list, i)) return list;
  const next = list.slice();
  next.splice(i + 1, 0, { ...list[i], key: nextKey() });
  return next;
}

export function rotatePage(list, i, delta) {
  if (!inRange(list, i)) return list;
  const next = list.slice();
  next[i] = { ...list[i], rotation: (((list[i].rotation + delta) % 360) + 360) % 360 };
  return next;
}

export function removePage(list, i) {
  if (!inRange(list, i) || list.length <= 1) return list; // a PDF needs at least one page
  return list.filter((_, idx) => idx !== i);
}

export const isChanged = (list, originalCount) =>
  list.length !== originalCount || list.some((p, i) => p.src !== i || p.rotation !== 0);

export const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
