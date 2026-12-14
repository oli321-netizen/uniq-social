import { spawn } from "child_process";
import { mkdir, writeFile, readFile } from "fs/promises";
import { planPunchZooms, punchZoomFilter, type PunchZoom } from "@/lib/keyframe-zoom";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function run(cmd: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
  });
}

function capture(cmd: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error(stderr || `${cmd} exited ${code}`))));
  });
}

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function checkPlan(duration: number, zooms: PunchZoom[]) {
  if (duration < 0.3) {
    assert(zooms.length === 0, `short clip should skip zoom (${duration})`);
    return;
  }
  assert(zooms.length === 2, `expected 2 zooms for ${duration}s, got ${zooms.length}`);
  const windowStart = duration * 0.1;
  const windowEnd = duration * 0.9;
  for (const zoom of zooms) {
    assert(zoom.start >= windowStart - 0.001, `zoom starts before 10% (${zoom.start} / ${duration})`);
    assert(zoom.start + zoom.ease * 2 + zoom.hold <= windowEnd + 0.001, `zoom ends after 90% (${zoom.start} / ${duration})`);
    assert(zoom.peak >= 1.08 - 1e-9 && zoom.peak <= 1.15 + 1e-9, `peak ${zoom.peak} out of range`);
    assert(Math.abs(zoom.offsetX) <= 0.22 + 1e-9 && Math.abs(zoom.offsetY) <= 0.22 + 1e-9, "offset too large");
    if (duration >= 8) {
      assert(Math.abs(zoom.ease - 0.3) < 0.001, `ease should stay 0.3s on long clips, got ${zoom.ease}`);
      assert(zoom.hold >= 0.5 - 0.001 && zoom.hold <= 1.5 + 0.001, `hold ${zoom.hold} out of range`);
    }
  }
  const [first, second] = zooms;
  const firstEnd = first.start + first.ease * 2 + first.hold;
  assert(second.start >= firstEnd - 0.001, `zooms overlap (${firstEnd} -> ${second.start})`);
}

type Probe = {
  duration: number;
  width: number;
  height: number;
  fps: number;
  frames: number;
  audioDuration: number | null;
};

async function probe(file: string): Promise<Probe> {
  const raw = await capture("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  const data = JSON.parse(raw) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string; nb_frames?: string; duration?: string }[];
  };
  const video = (data.streams || []).find((stream) => stream.codec_type === "video");
  const audio = (data.streams || []).find((stream) => stream.codec_type === "audio");
  const [num, den] = (video?.avg_frame_rate || "0/1").split("/");
  return {
    duration: Number(data.format?.duration || 0),
    width: video?.width || 0,
    height: video?.height || 0,
    fps: Number(den) ? Number(num) / Number(den) : Number(num),
    frames: Number(video?.nb_frames || 0),
    audioDuration: audio ? Number(audio.duration || 0) : null,
  };
}

async function audioMd5(file: string) {
  return (await capture("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a", "-f", "md5", "-"])).trim();
}

async function frame(file: string, time: number, dest: string) {
  await run("ffmpeg", ["-y", "-ss", time.toFixed(3), "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", dest]);
}

function whiteBox(data: Buffer, width: number, height: number) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 3;
      if (data[index] > 220 && data[index + 1] > 220 && data[index + 2] > 220) {
        count += 1;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { count, width: maxX >= 0 ? maxX - minX + 1 : 0, height: maxY >= 0 ? maxY - minY + 1 : 0, x: minX, y: minY };
}

function edgeBlack(data: Buffer, width: number, height: number) {
  let black = 0;
  const sample = (x: number, y: number) => {
    const index = (y * width + x) * 3;
    if (data[index] < 12 && data[index + 1] < 12 && data[index + 2] < 12) black += 1;
  };
  for (let x = 0; x < width; x += 1) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    sample(0, y);
    sample(width - 1, y);
  }
  return black;
}

function redCount(data: Buffer) {
  let count = 0;
  for (let index = 0; index < data.length; index += 3) {
    if (data[index] > 180 && data[index + 1] < 60 && data[index + 2] < 60) count += 1;
  }
  return count;
}

async function applyFilter(input: string, output: string, width: number, height: number, zooms: PunchZoom[]) {
  const graph = `/tmp/zoom-proof/graph.txt`;
  await writeFile(graph, `[0:v]${punchZoomFilter(width, height, zooms)}[v]`);
  await run("ffmpeg", [
    "-y",
    "-i",
    input,
    "-filter_complex_script",
    graph,
    "-map",
    "[v]",
    "-map",
    "0:a:0",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "copy",
    output,
  ]);
}

async function main() {
  for (const duration of [0.1, 0.5, 1.2, 3, 8, 15, 45]) {
    for (let seed = 1; seed <= 20; seed += 1) {
      checkPlan(duration, planPunchZooms(duration, mulberry32(seed * 1000 + duration * 10)));
    }
  }
  console.log("planner ok");

  await mkdir("/tmp/zoom-proof", { recursive: true });
  const width = 540;
  const height = 960;
  const src = "/tmp/zoom-proof/src.mp4";
  await run("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=0xe07020:s=${width}x${height}:d=6:r=30,format=yuv420p`,
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=44100:duration=6",
    "-filter_complex",
    `[0:v]drawbox=x=230:y=440:w=80:h=80:color=white:t=fill,drawbox=x=0:y=0:w=12:h=12:color=red:t=fill,drawbox=x=${width - 12}:y=0:w=12:h=12:color=lime:t=fill,drawbox=x=0:y=${height - 12}:w=12:h=12:color=blue:t=fill,drawbox=x=${width - 12}:y=${height - 12}:w=12:h=12:color=yellow:t=fill[v]`,
    "-map",
    "[v]",
    "-map",
    "1:a",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    src,
  ]);

  const zooms: PunchZoom[] = [
    { start: 1.2, ease: 0.3, hold: 0.8, peak: 1.12, offsetX: 0.2, offsetY: -0.1 },
    { start: 3.6, ease: 0.3, hold: 1.0, peak: 1.15, offsetX: -0.15, offsetY: 0.18 },
  ];
  const zoomed = "/tmp/zoom-proof/zoomed.mp4";
  await applyFilter(src, zoomed, width, height, zooms);

  const before = await probe(src);
  const after = await probe(zoomed);
  assert(Math.abs(after.duration - before.duration) < 0.02, `duration changed ${before.duration} -> ${after.duration}`);
  assert(Math.abs((after.audioDuration || 0) - (before.audioDuration || 0)) < 0.02, "audio duration changed");
  assert(after.width === before.width && after.height === before.height, "resolution changed");
  assert(Math.abs(after.fps - before.fps) < 0.01, `fps changed ${before.fps} -> ${after.fps}`);
  assert(after.frames === before.frames, `frame count changed ${before.frames} -> ${after.frames}`);
  const srcAudio = await audioMd5(src);
  const zoomAudio = await audioMd5(zoomed);
  assert(srcAudio === zoomAudio, "audio bitstream changed");

  const times = { rest: 0.4, peakA: 1.7, between: 2.95, peakB: 4.4 };
  const boxes: Record<string, ReturnType<typeof whiteBox>> = {};
  for (const [name, time] of Object.entries(times)) {
    const rawPath = `/tmp/zoom-proof/${name}.rgb`;
    await frame(zoomed, time, rawPath);
    const data = await readFile(rawPath);
    assert(data.length === width * height * 3, `bad frame ${name}`);
    const black = edgeBlack(data, width, height);
    assert(black === 0, `${name} has ${black} black edge pixels`);
    boxes[name] = whiteBox(data, width, height);
    console.log(name, boxes[name]);
  }
  assert(boxes.rest.width >= 76 && boxes.rest.width <= 84, `rest width ${boxes.rest.width}`);
  assert(boxes.peakA.width >= 86 && boxes.peakA.width <= 94, `peak A width ${boxes.peakA.width} expected ~${Math.round(80 * 1.12)}`);
  assert(boxes.between.width >= 76 && boxes.between.width <= 84, `between width ${boxes.between.width}`);
  assert(boxes.peakB.width >= 88 && boxes.peakB.width <= 96, `peak B width ${boxes.peakB.width} expected ~${Math.round(80 * 1.15)}`);
  assert(boxes.peakA.x !== boxes.rest.x || boxes.peakB.y !== boxes.rest.y, "offset did not move the frame");

  const randomZooms = planPunchZooms(6, mulberry32(70));
  await applyFilter(src, "/tmp/zoom-proof/random.mp4", width, height, randomZooms);
  const randomProbe = await probe("/tmp/zoom-proof/random.mp4");
  assert(Math.abs(randomProbe.duration - before.duration) < 0.02, "random plan changed duration");
  assert(randomProbe.frames === before.frames, "random plan changed frame count");

  const red = "/tmp/zoom-proof/red.png";
  await run("ffmpeg", ["-y", "-f", "lavfi", "-i", `color=c=red:s=${width}x${height}`, "-frames:v", "1", red]);
  const flashed = "/tmp/zoom-proof/flashed.mp4";
  const flashGraph = `[0:v]select='lt(n,45)',setpts=PTS-STARTPTS[pre];[0:v]select='gt(n,45)',setpts=PTS-STARTPTS[post];[1:v]scale=${width}:${height},setsar=1,fps=30,trim=end_frame=1,setpts=PTS-STARTPTS[one];[pre][one][post]concat=n=3:v=1:a=0[v]`;
  await writeFile("/tmp/zoom-proof/flash.txt", flashGraph);
  await run("ffmpeg", [
    "-y",
    "-i",
    src,
    "-i",
    red,
    "-filter_complex_script",
    "/tmp/zoom-proof/flash.txt",
    "-map",
    "[v]",
    "-map",
    "0:a:0",
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "copy",
    flashed,
  ]);
  const flashedZoom = "/tmp/zoom-proof/flashed-zoom.mp4";
  await applyFilter(flashed, flashedZoom, width, height, zooms);
  const flashedProbe = await probe(flashed);
  const bothProbe = await probe(flashedZoom);
  assert(Math.abs(bothProbe.duration - flashedProbe.duration) < 0.02, "zoom after flash changed duration");
  assert(bothProbe.frames === flashedProbe.frames, "zoom after flash changed frame count");
  assert((await audioMd5(flashed)) === (await audioMd5(flashedZoom)), "zoom after flash changed audio");
  await frame(flashedZoom, 45 / 30, "/tmp/zoom-proof/flash-frame.rgb");
  await frame(flashedZoom, 0.4, "/tmp/zoom-proof/flash-rest.rgb");
  const flashFrame = await readFile("/tmp/zoom-proof/flash-frame.rgb");
  const flashRest = await readFile("/tmp/zoom-proof/flash-rest.rgb");
  assert(redCount(flashFrame) > width * height * 0.5, "picture frame was not kept");
  assert(redCount(flashRest) < 500, "picture frame leaked into a neighboring frame");
  assert(edgeBlack(flashFrame, width, height) === 0, "zoomed picture frame has a black edge");

  await mkdir("/opt/cursor/artifacts/keyframe-zoom", { recursive: true });
  await run("ffmpeg", ["-y", "-ss", "0.40", "-i", zoomed, "-frames:v", "1", "/opt/cursor/artifacts/keyframe-zoom/before.png"]);
  await run("ffmpeg", ["-y", "-ss", "1.70", "-i", zoomed, "-frames:v", "1", "/opt/cursor/artifacts/keyframe-zoom/zoom.png"]);
  await run("ffmpeg", ["-y", "-ss", "4.40", "-i", zoomed, "-frames:v", "1", "/opt/cursor/artifacts/keyframe-zoom/zoom-second.png"]);
  console.log("zoom proof ok", { before: before.duration, after: after.duration, frames: after.frames, audio: srcAudio === zoomAudio });
}

const entry = process.argv[1] || "";
if (entry.endsWith("keyframe-zoom.test.ts")) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
