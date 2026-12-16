import { spawn } from "child_process";
import { mkdir } from "fs/promises";
import { mediaEndSeconds, packetEndFromCsv, planKeptSegments, protectedVoiceChain, sourceWindowFilters, videoHoldSeconds } from "@/lib/timeline";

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
  assert(packetEndFromCsv("1.0,0.02\n8.5,0.021\n") === 8.521, "packet end is the last sample");
  assert(Math.abs(videoHoldSeconds(7.8, 8.5, 0.04) - 0.74) < 0.001, "hold covers the audio past the video");
  const chain = protectedVoiceChain({ voiceEnd: 8.5, startPadMs: 20, endPadMs: 30, noise: true });
  assert(chain.indexOf("apad=whole_dur=8.500") < chain.indexOf("amix="), "voice is padded before the mix");
  assert(chain.includes("dropout_transition=0"), "mix must not fade the voice out early");
  assert(chain.includes("apad=pad_dur=0.030"), "the trailing pad is only the small duration pad");
  assert(!chain.includes("whole_dur=8.550"), "do not fill the picture length with silence");
  const tail = sourceWindowFilters(5.4, null);
  assert(tail.audio === "atrim=start=5.400,asetpts=PTS-STARTPTS", "the last segment reads to the last sample");
  assert(sourceWindowFilters(1, 2.5).video.includes("trim=start=1.000:end=2.500"), "middle segments trim in source time");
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

  await run("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=60:duration=8",
    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=7.2",
    "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=1.4",
    "-filter_complex", "[0:v]select='not(eq(mod(n,4),0))',setpts=PTS-STARTPTS[v];[1:a][2:a]concat=n=2:v=0:a=1[a]",
    "-map", "[v]", "-map", "[a]", "-fps_mode", "vfr",
    "-c:v", "libx265", "-tag:v", "hvc1", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-x265-params", "log-level=error:keyint=60", "-video_track_timescale", "600",
    "-c:a", "aac", "-ar", "48000", "-b:a", "128k", "/tmp/tail-proof/vfr.mov",
  ]);
  const vfrIn = await probe("/tmp/tail-proof/vfr.mov");
  const toneAt = async (file: string, start: number) => {
    const child = spawn("ffmpeg", ["-ss", String(start), "-i", file, "-t", "0.3", "-af", "highpass=f=700,lowpass=f=1100,astats=metadata=1:reset=0,ametadata=print:key=lavfi.astats.Overall.RMS_level", "-f", "null", "-"], { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    const code = await new Promise<number>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (status) => resolve(status ?? 1));
    });
    if (code !== 0) return -120;
    const levels = [...stderr.matchAll(/RMS_level=(-?\d+(?:\.\d+)?|inf|-inf)/g)].map((match) => Number(match[1])).filter((level) => Number.isFinite(level));
    return levels.length ? Math.max(...levels) : -120;
  };
  console.log("vfr input", { video: vfrIn.video.toFixed(3), audio: vfrIn.audio.toFixed(3) });

  await run("ffmpeg", ["-y", "-i", "/tmp/tail-proof/vfr.mov", "-ss", "0.100", "-to", "4.000", "-map", "0:v:0", "-map", "0:a:0", "-vf", "scale=720:1280,format=yuv420p,setsar=1", "-af", "asetrate=48000*1.02,aresample=48000,atempo=0.9902", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30", "-c:a", "aac", "/tmp/tail-proof/v0.mp4"]);
  await run("ffmpeg", ["-y", "-i", "/tmp/tail-proof/vfr.mov", "-ss", "4.020", "-map", "0:v:0", "-map", "0:a:0", "-vf", "setpts=0.990099*PTS,scale=720:1280,format=yuv420p,setsar=1", "-af", "atempo=1.0100", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30", "-r", "30", "-c:a", "aac", "/tmp/tail-proof/v1.mp4"]);
  await import("fs/promises").then((fs) => fs.writeFile("/tmp/tail-proof/vfr-list.txt", "file '/tmp/tail-proof/v0.mp4'\nfile '/tmp/tail-proof/v1.mp4'\n"));
  await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", "/tmp/tail-proof/vfr-list.txt", "-c", "copy", "/tmp/tail-proof/vfr-cat.mp4"]);
  const cat = await probe("/tmp/tail-proof/vfr-cat.mp4");
  console.log("after segments+concat", { video: cat.video.toFixed(3), audio: cat.audio.toFixed(3) });

  const oldNoise = cat.format.toFixed(3);
  await run("ffmpeg", ["-y", "-i", "/tmp/tail-proof/vfr-cat.mp4", "-f", "lavfi", "-t", oldNoise, "-i", `anoisesrc=d=${oldNoise}:c=pink:a=0.004`, "-filter_complex", "[0:v]scale=1080:1920,format=yuv420p,setsar=1[v];[0:a][1:a]amix=inputs=2:duration=first:weights=1 0.01[a]", "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30", "-r", "30", "-c:a", "aac", "/tmp/tail-proof/vfr-old.mp4"]);
  const oldOut = await probe("/tmp/tail-proof/vfr-old.mp4");
  const late = Math.max(0, cat.audio - 0.3);
  const oldTone = await toneAt("/tmp/tail-proof/vfr-old.mp4", late);
  console.log("old upscale mix", { video: oldOut.video.toFixed(3), audio: oldOut.audio.toFixed(3), tailTone: oldTone });

  const hold = videoHoldSeconds(cat.video, cat.audio, 0.04).toFixed(3);
  const voice = protectedVoiceChain({ voiceEnd: cat.audio, startPadMs: 20, endPadMs: 40, noise: true });
  const noise = (cat.audio + 0.06).toFixed(3);
  await run("ffmpeg", ["-y", "-i", "/tmp/tail-proof/vfr-cat.mp4", "-f", "lavfi", "-t", noise, "-i", `anoisesrc=d=${noise}:c=pink:a=0.004:r=48000`, "-filter_complex", `[0:v]tpad=start_duration=0.020:stop_duration=${hold}:start_mode=clone:stop_mode=clone,scale=1080:1920,format=yuv420p,setsar=1[v];${voice}`, "-map", "[v]", "-map", "[aout]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30", "-r", "30", "-c:a", "aac", "/tmp/tail-proof/vfr-new.mp4"]);
  const neu = await probe("/tmp/tail-proof/vfr-new.mp4");
  const newTone = await toneAt("/tmp/tail-proof/vfr-new.mp4", late);
  assert(neu.audio + 0.05 >= cat.audio, `upscale audio ${neu.audio} ended before the joined voice ${cat.audio}`);
  assert(newTone > -40, `upscale lost the ending tone (${newTone} dB)`);
  assert(oldOut.audio < cat.audio - 0.2, `old mix did not cut the tail (${oldOut.audio} vs ${cat.audio})`);
  assert(oldTone < -50, "the old mix was expected to drop the tone, so this fixture no longer shows the bug");
  console.log("new upscale mix", { video: neu.video.toFixed(3), audio: neu.audio.toFixed(3), tailTone: newTone });

  await run("ffmpeg", ["-y", "-i", "/tmp/tail-proof/vfr.mov", "-map", "0:v:0", "-map", "0:a:0", "-vf", "scale=1080:1920,format=yuv420p,setsar=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30", "-r", "30", "-c:a", "aac", "/tmp/tail-proof/vfr-off.mp4"]);
  const off = await probe("/tmp/tail-proof/vfr-off.mp4");
  const offTone = await toneAt("/tmp/tail-proof/vfr-off.mp4", Math.max(0, vfrIn.audio - 0.45));
  assert(off.audio + 0.05 >= vfrIn.audio, `options-off audio ${off.audio} shorter than input ${vfrIn.audio}`);
  assert(offTone > -40, `options-off lost the ending tone (${offTone} dB)`);
  console.log("options off", { video: off.video.toFixed(3), audio: off.audio.toFixed(3), tailTone: offTone });
  console.log("vfr tail kept");

  // Silence, then a loud ending. Output -to after pitch keeps the stream full of the
  // earlier audio and drops the ending. Source-time trim keeps the ending loud.
  await run("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=7.2",
    "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=6.6",
    "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=0.6",
    "-filter_complex", "[1:a][2:a]concat=n=2:v=0:a=1[a]",
    "-map", "0:v", "-map", "[a]", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
    "-c:a", "aac", "-ar", "48000", "/tmp/tail-proof/beep.mp4",
  ]);
  const pitch = 1.04;
  const speed = 0.99;
  const atempo = speed / pitch;
  const oldAf = `asetrate=44100*${pitch},aresample=44100,atempo=${atempo.toFixed(4)}`;
  await run("ffmpeg", ["-y", "-i", "/tmp/tail-proof/beep.mp4", "-ss", "0.05", "-to", "7.2", "-map", "0:v:0", "-map", "0:a:0", "-vf", `setpts=${(1 / speed).toFixed(6)}*PTS,format=yuv420p`, "-af", oldAf, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "/tmp/tail-proof/beep-old.mp4"]);
  const win = sourceWindowFilters(0.05, null);
  const newAf = `${win.audio},asetrate=48000*${pitch},aresample=48000,atempo=${atempo.toFixed(4)}`;
  await run("ffmpeg", ["-y", "-i", "/tmp/tail-proof/beep.mp4", "-map", "0:v:0", "-map", "0:a:0", "-vf", `${win.video},setpts=${(1 / speed).toFixed(6)}*PTS,format=yuv420p,setsar=1`, "-af", newAf, "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p", "-c:a", "aac", "/tmp/tail-proof/beep-new.mp4"]);
  const oldDur = await probe("/tmp/tail-proof/beep-old.mp4");
  const newDur = await probe("/tmp/tail-proof/beep-new.mp4");
  const oldEnd = await toneAt("/tmp/tail-proof/beep-old.mp4", Math.max(0, oldDur.audio - 0.35));
  const newEnd = await toneAt("/tmp/tail-proof/beep-new.mp4", Math.max(0, newDur.audio - 0.35));
  assert(oldEnd < -45, `output -to was expected to drop the ending tone, got ${oldEnd}`);
  assert(newEnd > -35, `source trim lost the ending tone (${newEnd} dB)`);
  console.log("segment trim", { oldEnd, oldAudio: oldDur.audio.toFixed(3), newEnd, newAudio: newDur.audio.toFixed(3) });
}

const entry = process.argv[1] || "";
if (entry.endsWith("timeline.test.ts")) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
