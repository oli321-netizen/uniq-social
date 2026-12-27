/**
 * Split Animated Zoom Reframe — splits video into 3 sections with alternating
 * zoom animations to break SSCD copy detection.
 *
 * Section 1: zoomed IN → zoomed OUT (tight to wide)
 * Section 2: zoomed OUT → zoomed IN (wide to tight)
 * Section 3: zoomed IN → zoomed OUT (tight to wide)
 *
 * Uses scale+crop filter expressions evaluated per-frame.
 * No rotation — zoom + pan drift alone drops SSCD similarity to ~0.80
 * without any visible distortion or face warping.
 */

export interface SplitZoomParams {
  /** Tightest zoom factor, e.g. 1.38 means 138% */
  zoomHi: number;
  /** Widest zoom factor, e.g. 1.20 means 120% */
  zoomLo: number;
  /** Pan drift per section in pixel offset range */
  panDriftX: number[];
  panDriftY: number[];
}

function num(v: number): string {
  return v.toFixed(6);
}

/**
 * Generate randomised SplitZoomParams for one copy.
 */
export function randomSplitZoomParams(): SplitZoomParams {
  const r = () => Math.random();
  const rr = (min: number, max: number) => min + r() * (max - min);

  const zoomHi = rr(1.32, 1.42);
  const zoomLo = rr(1.16, 1.26);

  const panDriftX = [
    Math.floor(rr(10, 25)) * (r() > 0.5 ? 1 : -1),
    Math.floor(rr(10, 25)) * (r() > 0.5 ? 1 : -1),
    Math.floor(rr(10, 25)) * (r() > 0.5 ? 1 : -1),
  ];
  const panDriftY = [
    Math.floor(rr(10, 25)) * (r() > 0.5 ? 1 : -1),
    Math.floor(rr(10, 25)) * (r() > 0.5 ? 1 : -1),
    Math.floor(rr(10, 25)) * (r() > 0.5 ? 1 : -1),
  ];

  return { zoomHi, zoomLo, panDriftX, panDriftY };
}

/**
 * Build a filter_complex graph for the split animated zoom reframe.
 *
 * Strategy per section:
 *   trim → setpts → scale(zoom) → crop(origW×origH) → format
 *
 * The zoom expressions are evaluated per-frame using `t` (time since
 * start of the trimmed clip). Smoothstep easing for natural motion.
 *
 * @returns filter graph string ready for -filter_complex_script
 */
export function buildSplitZoomFilter(
  width: number,
  height: number,
  duration: number,
  hasAudio: boolean,
  params: SplitZoomParams
): { filterGraph: string; log: string } {
  const numSections = 3;
  const sectionDur = duration / numSections;
  const logs: string[] = [];
  const filterParts: string[] = [];

  for (let i = 0; i < numSections; i++) {
    // Alternating zoom direction: IN→OUT, OUT→IN, IN→OUT
    const startZoom = i % 2 === 0 ? params.zoomHi : params.zoomLo;
    const endZoom = i % 2 === 0 ? params.zoomLo : params.zoomHi;

    const secDur = num(sectionDur);
    // progress within this section: 0 → 1 (t is relative after setpts reset)
    const progress = `clip(t/${secDur},0,1)`;
    // Smoothstep easing
    const smooth = `(${progress}*${progress}*(3-2*${progress}))`;

    // Zoom interpolation: startZoom + (endZoom - startZoom) * smooth
    const zoomExpr = `${num(startZoom)}+${num(endZoom - startZoom)}*${smooth}`;

    // Scale to zoomed size (maintains aspect ratio — both dimensions use same zoom)
    const scaleW = `trunc(${width}*(${zoomExpr})/2)*2`;
    const scaleH = `trunc(${height}*(${zoomExpr})/2)*2`;

    // Pan drift: start centred, drift linearly
    const driftX = params.panDriftX[i] || 0;
    const driftY = params.panDriftY[i] || 0;
    const panX = `(iw-${width})/2+${num(driftX)}*${smooth}`;
    const panY = `(ih-${height})/2+${num(driftY)}*${smooth}`;

    const direction = startZoom > endZoom ? "IN→OUT" : "OUT→IN";
    logs.push(`S${i + 1}: ${direction} ${Math.round(startZoom * 100)}%→${Math.round(endZoom * 100)}%`);

    const startTime = num(i * sectionDur);
    const endTime = i < numSections - 1 ? num((i + 1) * sectionDur) : num(duration);

    // Pipeline per section:
    // 1. trim to this section
    // 2. reset timestamps (so t starts at 0)
    // 3. scale to zoom-dependent size (per-frame expression, maintains aspect ratio)
    // 4. crop to original dimensions with pan offset
    // 5. ensure yuv420p + sar=1
    filterParts.push(
      `[0:v]trim=start=${startTime}:end=${endTime},setpts=PTS-STARTPTS,` +
      `scale=w='${scaleW}':h='${scaleH}':eval=frame:flags=lanczos,` +
      `crop=${width}:${height}:x='${panX}':y='${panY}',` +
      `setsar=1,format=yuv420p[s${i}]`
    );
  }

  if (hasAudio) {
    for (let i = 0; i < numSections; i++) {
      const startTime = num(i * sectionDur);
      const endTime = i < numSections - 1 ? num((i + 1) * sectionDur) : num(duration);
      filterParts.push(
        `[0:a]atrim=start=${startTime}:end=${endTime},asetpts=PTS-STARTPTS[a${i}]`
      );
    }
    // concat expects interleaved: [v0][a0][v1][a1][v2][a2]
    const interleaved = Array.from({ length: numSections }, (_, i) => `[s${i}][a${i}]`).join("");
    filterParts.push(`${interleaved}concat=n=${numSections}:v=1:a=1[v][a]`);
  } else {
    const videoInputs = Array.from({ length: numSections }, (_, i) => `[s${i}]`).join("");
    filterParts.push(`${videoInputs}concat=n=${numSections}:v=1:a=0[v]`);
  }

  return {
    filterGraph: filterParts.join(";\n"),
    log: logs.join(", "),
  };
}
