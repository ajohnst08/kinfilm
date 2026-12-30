// When was it filmed? File names are the most dependable record.
// "PXL_20250703_141530123.mp4", "20250703_141530.mp4", "VID-20250703-WA0001.mp4"
const STAMP = /(?:^|[^\d])(20\d\d)[-_.]?(0[1-9]|1[0-2])[-_.]?([0-2]\d|3[01])(?:[-_ T.]*([01]\d|2[0-3])[-_.:]?([0-5]\d)[-_.:]?([0-5]\d))?/;

// -> { t: milliseconds, exact: whether the name has the time of day too }, or null
export function dateFromName(name) {
  const m = STAMP.exec(name);
  if (!m) return null;
  const pixel = /^PXL_/i.test(name);           // Pixel names are UTC, everyone else's are local
  const parts = [+m[1], m[2] - 1, +m[3], +(m[4] ?? 12), +(m[5] ?? 0), +(m[6] ?? 0)];
  return { t: pixel && m[4] ? Date.UTC(...parts) : new Date(...parts).getTime(), exact: !!m[4] };
}
