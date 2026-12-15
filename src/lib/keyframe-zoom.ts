export type PunchZoom = {
  start: number;
  ease: number;
  hold: number;
  peak: number;
  offsetX: number;
  offsetY: number;
};

function num(value: number): string {
  return value.toFixed(4);
}

function smoothstep(progress: string): string {
  return `(${progress}*${progress}*(3-2*${progress}))`;
}

function curve(zoom: PunchZoom): string {
  const start = num(zoom.start);
  const ease = num(Math.max(zoom.ease, 0.001));
  const hold = num(Math.max(zoom.hold, 0));
  const peak = num(zoom.peak);
  const rise = `clip((t-${start})/${ease},0,1)`;
  const fall = `clip((t-(${start}+${ease}+${hold}))/${ease},0,1)`;
  const up = `1+(${peak}-1)*${smoothstep(rise)}`;
  const down = `1+(${peak}-1)*(1-${smoothstep(fall)})`;
  return `if(lt(t,${start}),1,if(lt(t,${start}+${ease}),${up},if(lt(t,${start}+${ease}+${hold}),${peak},if(lt(t,${start}+${ease}+${hold}+${ease}),${down},1))))`;
}

function zoomExpr(zooms: PunchZoom[]): string {
  return zooms.map(curve).reduce((combined, next) => `max(${combined},${next})`);
}

function strength(zoom: PunchZoom): string {
  const gain = Math.max(zoom.peak - 1, 0.0001);
  return `clip((${curve(zoom)}-1)/${num(gain)},0,1)`;
}

function offsetExpr(zooms: PunchZoom[], axis: "offsetX" | "offsetY"): string {
  return zooms.map((zoom) => `(${strength(zoom)})*${num(zoom[axis])}`).join("+");
}

function scaled(size: number, zoom: string): string {
  return `max(${size},trunc(${size}*(${zoom})/2)*2)`;
}

// Crop position is derived from the zoom expression. The crop filter's in_w
// stays at the unscaled frame size, which would pin every punch-in to the top-left.
function pan(size: number, zoom: string, offset: string): string {
  const margin = `(${scaled(size, zoom)}-${size})`;
  return `clip(trunc((${margin})/2*(1+(${offset}))/2)*2,0,${margin})`;
}

export function planPunchZooms(duration: number, random: () => number = Math.random): PunchZoom[] {
  if (!Number.isFinite(duration) || duration < 0.3) return [];
  const windowStart = duration * 0.1;
  const windowEnd = duration * 0.9;
  const span = windowEnd - windowStart;
  if (span < 0.12) return [];

  const gap = Math.min(0.2, span * 0.06);
  let ease = 0.3;
  let holdMin = 0.5;
  let holdMax = 1.5;
  const pairLength = (easeSeconds: number, holdSeconds: number) => 2 * (2 * easeSeconds + holdSeconds) + gap;
  if (pairLength(ease, holdMin) > span) {
    const per = Math.max(0.08, (span - gap) / 2);
    ease = Math.min(0.3, Math.max(0.04, per * 0.28));
    const hold = Math.max(0.04, per - 2 * ease);
    holdMin = hold;
    holdMax = hold;
  } else {
    holdMax = Math.min(1.5, Math.max(holdMin, (span - gap) / 2 - 2 * ease));
    holdMin = Math.min(holdMin, holdMax);
  }

  const holdFor = () => holdMin + random() * (holdMax - holdMin);
  const holdA = holdFor();
  const holdB = holdFor();
  const lengthA = 2 * ease + holdA;
  const lengthB = 2 * ease + holdB;
  const extra = Math.max(0, span - lengthA - lengthB - gap);
  const split = random();
  const between = random();
  const startA = windowStart + extra * split;
  const startB = startA + lengthA + gap + extra * (1 - split) * between;

  const punch = (start: number, hold: number): PunchZoom => ({
    start,
    ease,
    hold,
    peak: 1.08 + random() * 0.07,
    offsetX: (random() * 2 - 1) * 0.22,
    offsetY: (random() * 2 - 1) * 0.22,
  });

  return [punch(startA, holdA), punch(startB, holdB)];
}

export function punchZoomFilter(width: number, height: number, zooms: PunchZoom[]): string {
  const zoom = zoomExpr(zooms);
  const x = pan(width, zoom, offsetExpr(zooms, "offsetX"));
  const y = pan(height, zoom, offsetExpr(zooms, "offsetY"));
  return `scale=w='${scaled(width, zoom)}':h='${scaled(height, zoom)}':eval=frame,crop=${width}:${height}:x='${x}':y='${y}',setsar=1,format=yuv420p`;
}
