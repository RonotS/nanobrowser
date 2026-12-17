// An answer whose reply was cut off goes on in the next reply; the two are shown as one text.

/**
 * The rest of a cut answer put after what was kept of it. A model that says the last words again before it goes on has
 * them taken out: the longest overlap of at least 12 characters, spaces around it not counted.
 */
export function joinCut(kept: string, rest: string): string {
  if (!kept.trim()) return rest;
  const end = kept.trimEnd();
  const start = rest.trimStart();
  for (let n = Math.min(end.length, start.length, 400); n >= 12; n--) {
    if (end.endsWith(start.slice(0, n))) return end + start.slice(n);
  }
  return kept + rest;
}
