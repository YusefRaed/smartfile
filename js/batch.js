// Pure helpers for batch processing (unit tested, no DOM).

// Unique file name inside one ZIP: "report.pdf" twice becomes "report.pdf" and "report (2).pdf".
export function uniqueName(name, used) {
  const clean = String(name || "file").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_") || "file";
  if (!used.has(clean.toLowerCase())) { used.add(clean.toLowerCase()); return clean; }
  const dot = clean.lastIndexOf(".");
  const stem = dot > 0 ? clean.slice(0, dot) : clean, ext = dot > 0 ? clean.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${stem} (${n})${ext}`;
    if (!used.has(candidate.toLowerCase())) { used.add(candidate.toLowerCase()); return candidate; }
  }
}

export function summarizeBatch(items) {
  const count = (s) => items.filter((i) => i.status === s).length;
  const done = count("done"), failed = count("failed"), skipped = count("skipped");
  const parts = [`${done} done`];
  if (failed) parts.push(`${failed} failed`);
  if (skipped) parts.push(`${skipped} not started`);
  return { done, failed, skipped, text: parts.join(", ") };
}

// Keep at most `max` files. Returns the files to keep and how many were left out.
export function limitFiles(existing, added, max) {
  const room = Math.max(0, max - existing.length);
  return { files: [...existing, ...added.slice(0, room)], dropped: Math.max(0, added.length - room) };
}
