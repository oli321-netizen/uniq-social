/**
 * Smooth keyframe zoom — CapCut-style slow drift in/out across the video.
 * Splits the video into 2-3 segments, each slowly zooming in or out
 * with smooth easing. Subtle enough to look like professional editing.
 */

export type KeyframeSegment = {
  start: number;      // seconds
  end: number;        // seconds
  startZoom: number;  // e.g. 1.0 = no zoom, 1.06 = 6% zoomed in
  endZoom: number;
  offsetX: number;    // -1 to 1, focal point offset
  offsetY: number;
};

function num(v: number): string {
  return v.toFixed(6);
}

/** Smooth ease-in-out (cubic hermite) */
function easeInOut(progress: string): string {
  return `(${progress}*${progress}*(3-2*${progress}))`;
}

/** Build a zoom expression that interpolates across all segments */
function zoomExpr(segs: KeyframeSegment[]): string {
  // Build nested if-chain: for each segment, lerp startZoom→endZoom with easing
  let expr = "1.0";
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    const dur = Math.max(s.end - s.start, 0.001);
    const progress = `clip((t-${num(s.start)})/${num(dur)},0,1)`;
    const eased = easeInOut(progress);
    const lerp = `(${num(s.startZoom)}+(${num(s.endZoom - s.startZoom)})*${eased})`;
    expr = `if(lt(t,${num(s.end)}),${lerp},${expr})`;
  }
  // Before first segment, use first segment's startZoom
  if (segs.length > 0) {
    expr = `if(lt(t,${num(segs[0].start)}),${num(segs[0].startZoom)},${expr})`;
  }
  return expr;
}

/** Build offset expression that blends between segment focal points */
function offsetExpr(segs: KeyframeSegment[], axis: "offsetX" | "offsetY"): string {
  let expr = "0";
  for (let i = segs.length - 1; i >= 0; i--) {
    const s = segs[i];
    const dur = Math.max(s.end - s.start, 0.001);
    const progress = `clip((t-${num(s.start)})/${num(dur)},0,1)`;
    expr = `if(lt(t,${num(s.end)}),${num(s[axis])},${expr})`;
    void progress; // offset stays constant within segment
  }
  if (segs.length > 0) {
    expr = `if(lt(t,${num(segs[0].start)}),${num(segs[0][axis])},${expr})`;
  }
  return expr;
}

function scaled(size: number, zoom: string): string {
  return `max(${size},trunc(${size}*(${zoom})/2)*2)`;
}

function pan(size: number, zoom: string, offset: string): string {
  const margin = `(${scaled(size, zoom)}-${size})`;
  return `clip(trunc((${margin})/2*(1+(${offset}))/2)*2,0,${margin})`;
}

/**
 * Plan smooth keyframe zoom segments across the video.
 * Creates 2-3 segments that alternate between zooming in and zooming out,
 * covering roughly the full video duration.
 *
 * Zoom range: 3-7% — subtle enough to look natural, enough to change composition.
 */
export function planKeyframeZooms(duration: number, random: () => number = Math.random): KeyframeSegment[] {
  if (!Number.isFinite(duration) || duration < 1) return [];

  // Start slightly into the video and end slightly before the end
  const start = duration * 0.02;
  const end = duration * 0.98;
  const span = end - start;
  if (span < 0.5) return [];

  // 2-3 segments
  const numSegs = span > 5 ? (random() > 0.4 ? 3 : 2) : 2;
  const segments: KeyframeSegment[] = [];

  // Decide if first segment zooms in or out
  const startsZoomedIn = random() > 0.5;

  // Generate segment boundaries
  const segDurations: number[] = [];
  let totalWeight = 0;
  for (let i = 0; i < numSegs; i++) {
    const w = 0.7 + random() * 0.6; // random weight 0.7-1.3
    segDurations.push(w);
    totalWeight += w;
  }

  let cursor = start;
  for (let i = 0; i < numSegs; i++) {
    const segDur = (segDurations[i] / totalWeight) * span;
    const segEnd = i === numSegs - 1 ? end : cursor + segDur;

    // Alternate zoom direction
    const zoomingIn = (i % 2 === 0) === startsZoomedIn;

    // Zoom amount: 15-25%
    const zoomAmount = 1.0 + 0.15 + random() * 0.10;

    const startZoom = zoomingIn ? 1.0 : zoomAmount;
    const endZoom = zoomingIn ? zoomAmount : 1.0;

    // Subtle focal point offset — stays within safe bounds
    // Keep it subtle: ±15% offset so it doesn't drift to edges
    const offsetX = (random() * 2 - 1) * 0.15;
    const offsetY = (random() * 2 - 1) * 0.10; // less vertical drift

    segments.push({
      start: cursor,
      end: segEnd,
      startZoom,
      endZoom,
      offsetX,
      offsetY,
    });

    cursor = segEnd;
  }

  return segments;
}

/**
 * Build the ffmpeg filter string for smooth keyframe zooms.
 * Uses scale+crop with per-frame evaluation for smooth animation.
 */
export function keyframeZoomFilter(width: number, height: number, segs: KeyframeSegment[]): string {
  if (segs.length === 0) return "";
  const zoom = zoomExpr(segs);
  const offX = offsetExpr(segs, "offsetX");
  const offY = offsetExpr(segs, "offsetY");
  return `scale=w='${scaled(width, zoom)}':h='${scaled(height, zoom)}':eval=frame:flags=lanczos,crop=${width}:${height}:x='${pan(width, zoom, offX)}':y='${pan(height, zoom, offY)}'`;
}

// Keep old exports for backward compat (unused but imported elsewhere)
export type PunchZoom = KeyframeSegment;
export const planPunchZooms = planKeyframeZooms;
export const punchZoomFilter = keyframeZoomFilter;
