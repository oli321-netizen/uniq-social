import { spawn } from "child_process";
import { mkdir } from "fs/promises";
import { mediaEndSeconds, planKeptSegments } from "@/lib/timeline";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function run(cmd: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(stderr.slice(-500) || `${cmd} ${code}`))));
  });
}

function probe(file: string) {
  return new Promise<{ format: number; audio: number; video: number }>((resolve, reject) => {
    const child = spawn("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error("ffprobe failed"));
      const data = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string; duration?: string }[] };
      const audio = (data.streams || []).find((stream) => stream.codec_type === "audio");
      const video = (data.streams || []).find((stream) => stream.codec_type === "video");
      resolve({
        format: Number(data.format?.duration || 0),
        audio: Number(audio?.duration || 0),
        video: Number(video?.duration || 0),
      });
    });
  });
}

function tailTone(file: string) {
  return new Promise<number>((resolve, reject) => {
    const child = spawn("ffmpeg", ["-ss", "0", "-i", file, "-af", "atrim=start=7.6,highpass=f=700,lowpass=f=1100,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level", "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(stderr.slice(-300)));
      const levels = [...stderr.matchAll(/RMS_level=(-?\d+(?:\.\d+)?)/g)].map((match) => Number(match[1])).filter((level) => level > -80);
      resolve(levels.length ? Math.max(...levels) : -120);
    });
  });
}

async function encodeKept(input: string, output: string, speed: number) {
  const probed = await probe(input);
  const end = mediaEndSeconds(probed.format, [probed.audio, probed.video]);
  const startTrim = 0.12;
  const span = end - startTrim;
  const segments = planKeptSegments(span, [2.2, 4.4, 6.1]);
  assert(segments.length > 0 && segments[segments.length - 1][1] === span, "tail segment must reach the end");
  await mkdir("/tmp/tail-proof", { recursive: true });
  const files: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const [from, to] = segments[i];
    const srcStart = (startTrim + from).toFixed(3);
    const srcEnd = (startTrim + to).toFixed(3);
    const file = `/tmp/tail-proof/seg-${i}.mp4`;
    const pitch = 1.03;
    await run("ffmpeg", [
      "-y", "-i", input, "-ss", srcStart, "-to", srcEnd,
      "-map", "0:v:0", "-map", "0:a:0",
      "-vf", `setpts=${(1 / speed).toFixed(6)}*PTS,format=yuv420p,setsar=1`,
      "-af", `asetrate=44100*${pitch},aresample=44100,atempo=${(speed / pitch).toFixed(4)}`,
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-profile:v", "high", "-preset", "ultrafast", "-crf", "22",
      "-c:a", "aac", "-b:a", "128k", file,
    ]);
    files.push(file);
  }
  const list = "/tmp/tail-proof/list.txt";
  await import("fs/promises").then((fs) => fs.writeFile(list, files.map((file) => `file '${file}'`).join("\n")));
  await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", output]);
  return { probed, end, startTrim, speed };
}

async function main() {
  assert(mediaEndSeconds(8, [7.2, 8.4]) === 8.4, "audio longer than the container is the end");
  const whole = planKeptSegments(8, []);
  assert(whole.length === 1 && whole[0][0] === 0 && whole[0][1] === 8, "no cuts keeps the entire timeline");
  const kept = planKeptSegments(8, [1.2, 3, 7.9, 6]);
  assert(kept[kept.length - 1][1] === 8, "plan reaches the tail");
  assert(kept.every((segment, index) => index === 0 || segment[0] >= kept[index - 1][1]), "segments move forward");
  const droppedTail = planKeptSegments(8, [7.8]);
  assert(droppedTail[droppedTail.length - 1][1] === 8, "a late cut still keeps the tail");

  await mkdir("/tmp/tail-proof", { recursive: true });
  await run("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=8",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=7.6",
    "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=44100:duration=0.4",
    "-filter_complex", "[1:a][2:a]concat=n=2:v=0:a=1[a]",
    "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-g", "90",
    "-c:a", "aac", "/tmp/tail-proof/talk.mp4",
  ]);
  await run("ffmpeg", [
    "-y", "-i", "/tmp/tail-proof/talk.mp4", "-c:v", "libx265", "-tag:v", "hvc1", "-preset", "ultrafast",
    "-x265-params", "log-level=error:keyint=90", "-pix_fmt", "yuv420p", "-c:a", "copy", "/tmp/tail-proof/talk.mov",
  ]);

  for (const [label, input, speed] of [["mp4", "/tmp/tail-proof/talk.mp4", 1], ["hevc", "/tmp/tail-proof/talk.mov", 1.01]] as const) {
    const info = await encodeKept(input, `/tmp/tail-proof/${label}-out.mp4`, speed);
    const out = await probe(`/tmp/tail-proof/${label}-out.mp4`);
    const scaled = (info.probed.audio - info.startTrim) / speed;
    assert(out.audio + 0.08 >= scaled, `${label} audio ${out.audio} shorter than ${scaled}`);
    const tone = await tailTone(`/tmp/tail-proof/${label}-out.mp4`);
    assert(tone > -35, `${label} lost the ending tone (${tone} dB)`);
    console.log(label, { audio: out.audio.toFixed(3), scaled: scaled.toFixed(3), tone });
  }
  console.log("tail kept ok");
}

const entry = process.argv[1] || "";
if (entry.endsWith("timeline.test.ts")) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
