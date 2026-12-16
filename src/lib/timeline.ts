/** Longest real timeline. iPhone HEVC often reports a shorter format or video duration than the audio. */
export function mediaEndSeconds(formatDur: number, streamDurations: number[]): number {
  const values = [formatDur, ...streamDurations].filter((value) => Number.isFinite(value) && value > 0);
  return values.length ? Math.max(...values) : 0;
}

/**
 * Kept ranges on the timeline after the start trim.
 * Tiny middle slivers may be removed. The last range always runs to `span`.
 */
export function planKeptSegments(span: number, cuts: number[], sliver = 0.02): [number, number][] {
  if (!(span > 0.05)) return [];
  const points = [...cuts]
    .filter((cut) => Number.isFinite(cut) && cut > 0.2 && cut < span - 0.35)
    .sort((a, b) => a - b);
  const segments: [number, number][] = [];
  let prev = 0;
  for (const cut of points) {
    if (cut - prev < 0.3) continue;
    const segEnd = cut - sliver;
    if (segEnd > prev + 0.05) segments.push([prev, segEnd]);
    prev = cut;
  }
  if (span - prev > 0.01) segments.push([prev, span]);
  else if (segments.length === 0) segments.push([0, span]);
  else segments[segments.length - 1][1] = span;
  return segments;
}
