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

// ---------- Multi-PDF organizer ("lanes") ----------
// A lane is one PDF shown as its own row: { id, name, pages: [{ key, doc, src, rotation }] }.
// doc is the id of the source document, src the 0-based page inside it. Download joins all lanes top to bottom.
export const createLanePages = (count, doc) => Array.from({ length: Math.max(0, count) }, (_, src) => ({ key: nextKey(), doc, src, rotation: 0 }));
export const totalPages = (lanes) => lanes.reduce((n, l) => n + l.pages.length, 0);
export const flatPages = (lanes) => lanes.flatMap((l) => l.pages);

// Moves a page inside one lane (same rules as movePage) or into another lane (inserted before index `to`).
export function movePageAcross(lanes, from, to) {
  const src = lanes[from.lane], dst = lanes[to.lane];
  if (!src || !dst || !inRange(src.pages, from.index) || !Number.isInteger(to.index)) return lanes;
  if (from.lane === to.lane) {
    const moved = movePage(src.pages, from.index, to.index);
    return moved === src.pages ? lanes : lanes.map((l, i) => (i === from.lane ? { ...l, pages: moved } : l));
  }
  const item = src.pages[from.index];
  const at = Math.max(0, Math.min(dst.pages.length, to.index));
  return lanes.map((l, i) => {
    if (i === from.lane) return { ...l, pages: l.pages.filter((_, idx) => idx !== from.index) };
    if (i === to.lane) { const next = l.pages.slice(); next.splice(at, 0, item); return { ...l, pages: next }; }
    return l;
  });
}

const editLane = (lanes, li, fn) => lanes.map((l, i) => (i === li ? { ...l, pages: fn(l.pages) } : l));
export const rotateLanePage = (lanes, li, i, d) => (lanes[li] ? editLane(lanes, li, (p) => rotatePage(p, i, d)) : lanes);
export const duplicateLanePage = (lanes, li, i) => (lanes[li] ? editLane(lanes, li, (p) => duplicatePage(p, i)) : lanes);
export function removeLanePage(lanes, li, i) {
  if (!lanes[li] || !inRange(lanes[li].pages, i) || totalPages(lanes) <= 1) return lanes; // the result needs at least one page
  return editLane(lanes, li, (p) => p.filter((_, idx) => idx !== i));
}
export const removeLane = (lanes, li) => (lanes[li] && totalPages(lanes) > lanes[li].pages.length ? lanes.filter((_, i) => i !== li) : lanes);

// True when the combined result differs from a single untouched document.
export function lanesChanged(lanes, docCount, numPages) {
  const flat = flatPages(lanes);
  return docCount > 1 || flat.length !== numPages || flat.some((p, i) => p.src !== i || p.rotation !== 0);
}

// After the lanes were exported into one merged file, rebuild them as consecutive page ranges of that file.
export function rebuildLanes(meta, doc) {
  let at = 0;
  return meta.map((m) => ({ id: m.id, name: m.name, pages: Array.from({ length: m.count }, () => ({ key: nextKey(), doc, src: at++, rotation: 0 })) }));
}
