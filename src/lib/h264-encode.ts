export function evenDim(value: number): number {
  const n = Math.max(2, Math.floor(Number.isFinite(value) ? Math.abs(value) : 2));
  return n - (n % 2);
}

/** curves/eq can emit RGB 4:4:4. High profile libx264 only opens 8-bit 4:2:0. */
export function ensureYuv420(filter: string): string {
  return `${filter},format=yuv420p,setsar=1`;
}

export function h264EncodeArgs(options: {
  crf: number;
  preset?: string;
  profile?: string;
  gop?: number;
  fps?: number | null;
  tune?: string;
}): string {
  const preset = options.preset || "veryfast";
  const profile = options.profile === "main" ? "main" : "high";
  const tune = options.tune ? `-tune ${options.tune} ` : "";
  const gop = options.gop && options.gop > 0 ? `-g ${Math.round(options.gop)} ` : "";
  let rate = "";
  if (options.fps && Number.isFinite(options.fps) && options.fps > 0) {
    const thousand = Math.max(1, Math.round(options.fps * 1000));
    rate = `-r ${thousand}/1000 `;
  }
  const crf = Math.min(30, Math.max(10, Math.round(options.crf)));
  return `-c:v libx264 -pix_fmt yuv420p -profile:v ${profile} -preset ${preset} ${tune}-crf ${crf} ${gop}${rate}`.trim();
}
