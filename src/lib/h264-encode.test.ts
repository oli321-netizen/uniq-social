import { spawn } from "child_process";
import { mkdir } from "fs/promises";
import { evenDim, ensureYuv420, h264EncodeArgs } from "@/lib/h264-encode";
import { planPunchZooms, punchZoomFilter } from "@/lib/keyframe-zoom";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function run(cmd: string, args: string[]) {
  return new Promise<{ code: number; stderr: string }>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stderr }));
  });
}

function captureProbe(file: string) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(stdout) : reject(new Error("ffprobe failed"))));
  });
}

async function probe(file: string) {
  return JSON.parse(await captureProbe(file)) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; pix_fmt?: string; avg_frame_rate?: string; duration?: string }[];
  };
}

function videoOf(data: Awaited<ReturnType<typeof probe>>) {
  const video = (data.streams || []).find((stream) => stream.codec_type === "video");
  const audio = (data.streams || []).find((stream) => stream.codec_type === "audio");
  assert(video, "missing video");
  return { video, audio, duration: Number(data.format?.duration || 0) };
}

async function main() {
  assert(evenDim(1080) === 1080 && evenDim(1920) === 1920, "even sizes stay even");
  assert(evenDim(1081) === 1080 && evenDim(3) === 2, "odd sizes round down to even");
  assert(ensureYuv420("curves=preset=none").endsWith("format=yuv420p,setsar=1"), "filter ends in 4:2:0");
  const args = h264EncodeArgs({ crf: 17, profile: "high", gop: 55, fps: 29.98 });
  assert(args.indexOf("-pix_fmt yuv420p") < args.indexOf("-profile:v high"), "pix_fmt comes before profile");
  assert(!args.includes("-level"), "encoder level is left to x264");
  assert(args.includes("-r 29980/1000"), `fps should be a rational, got ${args}`);

  await mkdir("/tmp/hevc-proof", { recursive: true });
  const source = "/tmp/hevc-proof/iphone.mov";
  const made = await run("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30000/1001:duration=1.2",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=1.2",
    "-filter_complex", "[0:v]format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709[v]",
    "-map", "[v]", "-map", "1:a",
    "-c:v", "libx265", "-tag:v", "hvc1", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30",
    "-c:a", "aac", "-shortest", source,
  ]);
  assert(made.code === 0, `could not make HEVC sample\n${made.stderr.slice(-400)}`);

  const curves = "curves=r='0/0 0.25/0.2480 0.75/0.7520 1/1':g='0/0 0.25/0.2510 0.75/0.7490 1/1':b='0/0 0.25/0.2490 0.75/0.7510 1/1'";
  const chain = `crop=1008:1794:42:62,scale=1080:1920,hflip,eq=brightness=-0.0087:contrast=1.0264:saturation=1.0208:gamma=0.991,hue=h=-0.02,colorchannelmixer=rr=1.0022:gg=1.0069:bb=0.9909,${curves},scale=1086:1914:flags=lanczos,scale=1080:1920:flags=lanczos,setpts=0.996115*PTS`;
  const broken = await run("ffmpeg", ["-y", "-i", source, "-t", "0.4", "-vf", chain, "-an", "-c:v", "libx264", "-profile:v", "high", "-preset", "veryfast", "-crf", "18", "-level", "5.1", "/tmp/hevc-proof/broken.mp4"]);
  assert(broken.code !== 0 && /4:4:4|opening encoder/i.test(broken.stderr), "unfixed curves chain should be rejected by high profile");

  const fixedVf = ensureYuv420(chain);
  const fixedArgs = h264EncodeArgs({ crf: 18, profile: "high", gop: 55, fps: 29.98 }).split(" ");
  const fixed = await run("ffmpeg", ["-y", "-i", source, "-t", "0.4", "-map", "0:v:0", "-map", "0:a:0?", "-vf", fixedVf, "-af", "atempo=1.0039,aresample=44100", ...fixedArgs, "-c:a", "aac", "-b:a", "96k", "/tmp/hevc-proof/fixed.mp4"]);
  assert(fixed.code === 0, `fixed segment encode failed\n${fixed.stderr.slice(-500)}`);
  const segment = videoOf(await probe("/tmp/hevc-proof/fixed.mp4"));
  assert(segment.video.pix_fmt === "yuv420p", `pix fmt ${segment.video.pix_fmt}`);
  assert(segment.video.width === 1080 && segment.video.height === 1920, "resolution changed");
  assert((segment.video.width || 0) % 2 === 0 && (segment.video.height || 0) % 2 === 0, "odd dimensions");
  assert(segment.audio, "audio missing");
  assert(Math.abs(segment.duration - 0.4) < 0.08, `duration ${segment.duration}`);

  const chroma = await run("ffmpeg", ["-y", "-i", "/tmp/hevc-proof/fixed.mp4", "-vf", "format=yuv422p,format=yuv420p", ...h264EncodeArgs({ crf: 18 }).split(" "), "-c:a", "copy", "/tmp/hevc-proof/chroma.mp4"]);
  assert(chroma.code === 0, `chroma pass failed\n${chroma.stderr.slice(-400)}`);
  const pad = await run("ffmpeg", ["-y", "-i", "/tmp/hevc-proof/chroma.mp4", "-vf", ensureYuv420("tpad=start_duration=0.02:stop_duration=0.02:start_mode=clone:stop_mode=clone"), "-af", "adelay=20|20,apad=pad_dur=0.02", ...h264EncodeArgs({ crf: 18 }).split(" "), "-c:a", "aac", "-b:a", "96k", "/tmp/hevc-proof/pad.mp4"]);
  assert(pad.code === 0, `pad pass failed\n${pad.stderr.slice(-400)}`);

  const flashGraph = "[0:v]format=yuv420p,select='lt(n,3)',setpts=PTS-STARTPTS[pre];[0:v]format=yuv420p,select='gt(n,3)',setpts=PTS-STARTPTS[post];[1:v]scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p,fps=30,trim=end_frame=1,setpts=PTS-STARTPTS[one];[pre][one][post]concat=n=3:v=1:a=0,format=yuv420p[v]";
  const image = await run("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=red:s=200x200", "-frames:v", "1", "/tmp/hevc-proof/flash.png"]);
  assert(image.code === 0, "flash image failed");
  const flash = await run("ffmpeg", ["-y", "-i", "/tmp/hevc-proof/pad.mp4", "-i", "/tmp/hevc-proof/flash.png", "-filter_complex", flashGraph, "-map", "[v]", "-map", "0:a:0?", ...h264EncodeArgs({ crf: 18, tune: "zerolatency" }).split(" "), "-c:a", "copy", "/tmp/hevc-proof/flash.mp4"]);
  assert(flash.code === 0, `picture flash failed\n${flash.stderr.slice(-400)}`);

  const zooms = planPunchZooms(1, () => 0.4);
  const zoom = await run("ffmpeg", ["-y", "-i", "/tmp/hevc-proof/flash.mp4", "-vf", punchZoomFilter(1080, 1920, zooms), "-map", "0:v:0", "-map", "0:a:0?", ...h264EncodeArgs({ crf: 18 }).split(" "), "-c:a", "copy", "/tmp/hevc-proof/zoom.mp4"]);
  assert(zoom.code === 0, `zoom failed\n${zoom.stderr.slice(-400)}`);
  const zoomed = videoOf(await probe("/tmp/hevc-proof/zoom.mp4"));
  assert(zoomed.video.pix_fmt === "yuv420p" && zoomed.video.width === 1080 && zoomed.video.height === 1920, "zoom output changed geometry");
  assert(zoomed.audio && Math.abs((zoomed.audio.duration || 0) - (zoomed.video.duration || 0)) < 0.15, "zoom lost audio sync");

  const upscale = await run("ffmpeg", ["-y", "-i", "/tmp/hevc-proof/zoom.mp4", "-vf", ensureYuv420("scale=2160:3840:flags=lanczos"), ...h264EncodeArgs({ crf: 20, fps: 30 }).split(" "), "-c:a", "copy", "/tmp/hevc-proof/upscale.mp4"]);
  assert(upscale.code === 0, `4k pass failed\n${upscale.stderr.slice(-400)}`);
  const fourk = videoOf(await probe("/tmp/hevc-proof/upscale.mp4"));
  assert(fourk.video.width === 2160 && fourk.video.height === 3840 && fourk.video.pix_fmt === "yuv420p", "4k geometry");
  assert(fourk.video.avg_frame_rate === "30/1" || fourk.video.avg_frame_rate === "30000/1000", `fps ${fourk.video.avg_frame_rate}`);
  console.log("hevc encode ok", { duration: fourk.duration, fps: fourk.video.avg_frame_rate });
}

const entry = process.argv[1] || "";
if (entry.endsWith("h264-encode.test.ts")) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
