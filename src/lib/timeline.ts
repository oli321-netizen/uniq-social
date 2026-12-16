/** Longest real timeline. iPhone HEVC often reports a shorter format or video duration than the audio. */
export function mediaEndSeconds(formatDur: number, streamDurations: number[]): number {
  const values = [formatDur, ...streamDurations].filter((value) => Number.isFinite(value) && value > 0);
  return values.length ? Math.max(...values) : 0;
}

/** End time of the last audio packet. Stream duration often stops at the video track. */
export function packetEndFromCsv(csv: string): number {
  let end = 0;
  for (const line of csv.split(/\r?\n/)) {
    const [ptsRaw, durRaw] = line.split(",");
    const pts = Number(ptsRaw);
    if (!Number.isFinite(pts)) continue;
    const dur = Number(durRaw);
    end = Math.max(end, pts + (Number.isFinite(dur) && dur > 0 ? dur : 0));
  }
  return end;
}

/** How long to hold the last frame so playback reaches the last audio sample, plus any extra end pad. */
export function videoHoldSeconds(videoDur: number, audioEnd: number, extraEnd = 0): number {
  const extra = Number.isFinite(extraEnd) && extraEnd > 0 ? extraEnd : 0;
  const gap = videoDur > 0 && audioEnd > videoDur ? audioEnd - videoDur : 0;
  return gap + extra;
}

/**
 * Cut a segment in source time, before speed or pitch. An output -to after atempo
 * stops the sped audio early and the later pad fills the hole with silence.
 * A null end reads through the last sample.
 */
export function sourceWindowFilters(start: number, end: number | null): { video: string; audio: string } {
  const from = Math.max(0, start).toFixed(3);
  if (end == null || !(end > start)) {
    return {
      video: `trim=start=${from},setpts=PTS-STARTPTS`,
      audio: `atrim=start=${from},asetpts=PTS-STARTPTS`,
    };
  }
  const to = end.toFixed(3);
  return {
    video: `trim=start=${from}:end=${to},setpts=PTS-STARTPTS`,
    audio: `atrim=start=${from}:end=${to},asetpts=PTS-STARTPTS`,
  };
}

/**
 * Keep the voice through the noise mix. amix otherwise closes when the video track
 * ends. The trailing pad is only the small intentional duration pad, not a fill
 * up to the picture length (that fill is silence where the words should be).
 */
export function protectedVoiceChain(options: {
  voiceEnd: number;
  startPadMs: number;
  endPadMs: number;
  noise: boolean;
}): string {
  const voiceEnd = Math.max(0, options.voiceEnd);
  const start = Math.max(0, Math.round(options.startPadMs));
  const end = Math.max(0, Math.round(options.endPadMs));
  if (options.noise) {
    let chain = `[0:a]apad=whole_dur=${voiceEnd.toFixed(3)}[voice];[voice][1:a]amix=inputs=2:duration=first:dropout_transition=0:weights=1 0.01`;
    if (start > 0 || end > 0) chain += `[mixed];[mixed]adelay=${start}|${start},apad=pad_dur=${(end / 1000).toFixed(3)}`;
    return `${chain}[aout]`;
  }
  if (start > 0 || end > 0) {
    return `[0:a]adelay=${start}|${start},apad=pad_dur=${(end / 1000).toFixed(3)}[aout]`;
  }
  return "";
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
