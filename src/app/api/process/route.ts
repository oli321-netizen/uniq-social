import { NextRequest, NextResponse } from "next/server";
import { writeFile, mkdir, rm } from "fs/promises";
import { exec } from "child_process";
import { promisify } from "util";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { createWriteStream } from "fs";
import path from "path";
import { randomUUID, createHash } from "crypto";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { deductCredits, refundCredits, type CreditSource } from "@/lib/users";
import { rateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/prisma";
import { planPunchZooms, punchZoomFilter } from "@/lib/keyframe-zoom";
import { buildSplitZoomFilter, randomSplitZoomParams } from "@/lib/split-zoom";
import { ensureYuv420, evenDim, h264EncodeArgs } from "@/lib/h264-encode";
import { mediaEndSeconds, packetEndFromCsv, planKeptSegments, protectedVoiceChain, sourceWindowFilters, videoHoldSeconds } from "@/lib/timeline";
import { withFfmpegSlot } from "@/lib/ffmpeg-slot";
import { createProcessJob, updateProcessJob } from "@/lib/process-jobs";

/** Stream a Web API File/Blob to disk without buffering in memory */
async function streamToDisk(file: { stream: () => ReadableStream<Uint8Array> }, dest: string): Promise<void> {
  const webStream = file.stream();
  const nodeReadable = Readable.fromWeb(webStream as Parameters<typeof Readable.fromWeb>[0]);
  const ws = createWriteStream(dest);
  await pipeline(nodeReadable, ws);
}

const rawExec = promisify(exec);
function execAsync(command: string, options?: { maxBuffer?: number }) {
  return withFfmpegSlot(() => rawExec(command, options)) as Promise<{ stdout: string; stderr: string }>;
}

// Increase exec buffer to 50MB for large video outputs
const EXEC_OPTIONS = { maxBuffer: 50 * 1024 * 1024 };

async function probeAV(file: string): Promise<{ video: number; audio: number }> {
  try {
    const { stdout } = await rawExec(
      `ffprobe -v error -print_format json -show_streams ${JSON.stringify(file)}`,
      EXEC_OPTIONS
    );
    const data = JSON.parse(stdout) as { streams?: { codec_type?: string; duration?: string }[] };
    let video = 0;
    let audio = 0;
    for (const stream of data.streams || []) {
      const dur = parseFloat(stream.duration || "0") || 0;
      if (stream.codec_type === "video") video = Math.max(video, dur);
      if (stream.codec_type === "audio") audio = Math.max(audio, dur);
    }
    return { video, audio };
  } catch {
    return { video: 0, audio: 0 };
  }
}

type MetadataProfile = "capcut" | "snapchat" | "iphone" | "random";

interface CaptionWord {
  word: string;
  start: number;
  end: number;
}

interface CaptionConfig {
  enabled: boolean;
  words: CaptionWord[];
  style: "bold-white" | "yellow-pop" | "minimal" | "shadow" | "outline";
  position: "bottom" | "center" | "top";
  fontSize: "small" | "medium" | "large";
  allCaps: boolean;
}

interface ProcessingConfig {
  trimMin: number;
  trimMax: number;
  cutsMin: number;
  cutsMax: number;
  zoomMin: number;
  zoomMax: number;
  grain: boolean;
  grainIntensity: number;
  sharpen: boolean;
  sharpenAmount: number;
  mirror: boolean;
  metadata: MetadataProfile | MetadataProfile[];
  thumbnailRandomise: boolean;
  hiddenEmoji: boolean;
  speedShift: boolean;
  cropOffset: boolean;
  hueShift: boolean;
  // Anti-detection features
  audioPitchShift: boolean;
  audioNoiseFloor: boolean;
  colourChannelShift: boolean;
  encodingProfileRandom: boolean;
  audioBitrateRandom: boolean;
  durationPad: boolean;
  borderPad: boolean;
  // New anti-detection features v2
  frameRateShift: boolean;
  noiseSeed: boolean;
  gopScatter: boolean;
  chromaJitter: boolean;
  // Anti-detection v3: aggressive perceptual hash breakers
  resolutionShift: boolean;
  colourGrade: boolean;
  spatialShift: boolean;
  firstFrameHammer: boolean;
  pictureFlash?: boolean;
  keyframeZoom?: boolean;
  evolvedFlash?: boolean;
  slowMoSection?: boolean;
  subtleFilter?: boolean;
  reframeZoom?: boolean;
  trimEnd?: number;
  captions?: CaptionConfig;
  picIndices?: number[];
}

// Realistic Lavf version strings (CapCut uses ffmpeg internally)
const LAVF_VERSIONS = [
  "Lavf60.16.100", "Lavf60.3.100", "Lavf59.27.100", "Lavf60.10.100",
  "Lavf61.1.100", "Lavf59.16.100", "Lavf60.22.100", "Lavf61.3.100",
];

// iPhone models for realistic Apple metadata
const IPHONE_MODELS = [
  "iPhone 13", "iPhone 13 Pro", "iPhone 13 Pro Max",
  "iPhone 14", "iPhone 14 Pro", "iPhone 14 Pro Max",
  "iPhone 15", "iPhone 15 Pro", "iPhone 15 Pro Max",
  "iPhone 16", "iPhone 16 Pro", "iPhone 16 Pro Max",
];

const IOS_VERSIONS = ["17.5.1", "17.6", "17.6.1", "18.0", "18.0.1", "18.1", "18.2"];

// Generate a random ISO timestamp within the last N days
function randomRecentTimestamp(maxDaysAgo: number = 7): string {
  const now = Date.now();
  const offset = Math.floor(Math.random() * maxDaysAgo * 24 * 60 * 60 * 1000);
  const date = new Date(now - offset);
  date.setHours(Math.floor(Math.random() * 14) + 8); // 8am-10pm
  date.setMinutes(Math.floor(Math.random() * 60));
  date.setSeconds(Math.floor(Math.random() * 60));
  return date.toISOString().replace(/\.\d{3}Z$/, ".000000Z");
}

function pickRandom<T>(arr: T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

function rand(min: number, max: number): number {
  return Math.random() * (max - min) + min;
}

type UploadPart = {
  arrayBuffer: () => Promise<ArrayBuffer>;
  stream: () => ReadableStream<Uint8Array>;
  size: number;
  type: string;
  name: string;
};

function asUpload(value: unknown): UploadPart | null {
  if (value == null || typeof value === "string" || typeof value !== "object") return null;
  const record = value as { arrayBuffer?: unknown; stream?: unknown; size?: unknown; type?: unknown; name?: unknown };
  if (typeof record.arrayBuffer !== "function" || typeof record.size !== "number" || typeof record.type !== "string") return null;
  return {
    arrayBuffer: record.arrayBuffer.bind(record) as () => Promise<ArrayBuffer>,
    stream: (typeof record.stream === "function" ? record.stream.bind(record) : () => new ReadableStream()) as () => ReadableStream<Uint8Array>,
    size: record.size,
    type: record.type,
    name: typeof record.name === "string" ? record.name : "",
  };
}

function buildMetadataProfile(profileName: string): { format: string[]; video: string[]; audio: string[]; brand: string } {
  const creationTime = randomRecentTimestamp();

  switch (profileName) {
    case "capcut": {
      const lavfVersion = pickRandom(LAVF_VERSIONS);
      return {
        format: [
          "-metadata", `creation_time=${creationTime}`,
          "-metadata", `encoder=${lavfVersion}`,
          "-metadata", "comment=Made with CapCut",
          "-metadata", "minor_version=512",
        ],
        video: [
          "-metadata:s:v", "handler_name=Core Media Video",
          "-metadata:s:v", `creation_time=${creationTime}`,
          "-metadata:s:v", "language=und",
          "-metadata:s:v", "vendor_id=[0][0][0][0]",
        ],
        audio: [
          "-metadata:s:a", "handler_name=Core Media Audio",
          "-metadata:s:a", `creation_time=${creationTime}`,
          "-metadata:s:a", "language=und",
          "-metadata:s:a", "vendor_id=[0][0][0][0]",
        ],
        brand: "mp42",
      };
    }

    case "snapchat": {
      return {
        format: [
          "-metadata", `creation_time=${creationTime}`,
          "-metadata", "encoder=Snapchat",
          "-metadata", "minor_version=0",
        ],
        video: [
          "-metadata:s:v", "handler_name=VideoHandler",
          "-metadata:s:v", `creation_time=${creationTime}`,
          "-metadata:s:v", "language=und",
          "-metadata:s:v", "vendor_id=[0][0][0][0]",
        ],
        audio: [
          "-metadata:s:a", "handler_name=SoundHandler",
          "-metadata:s:a", `creation_time=${creationTime}`,
          "-metadata:s:a", "language=und",
          "-metadata:s:a", "vendor_id=[0][0][0][0]",
        ],
        brand: "isom",
      };
    }

    case "iphone": {
      const model = pickRandom(IPHONE_MODELS);
      const iosVersion = pickRandom(IOS_VERSIONS);
      return {
        format: [
          "-metadata", `creation_time=${creationTime}`,
          "-metadata", "encoder=Apple",
          "-metadata", "com.apple.quicktime.make=Apple",
          "-metadata", `com.apple.quicktime.model=${model}`,
          "-metadata", `com.apple.quicktime.software=${iosVersion}`,
          "-metadata", "minor_version=0",
        ],
        video: [
          "-metadata:s:v", "handler_name=Core Media Video",
          "-metadata:s:v", `creation_time=${creationTime}`,
          "-metadata:s:v", "language=und",
          "-metadata:s:v", "vendor_id=appl",
        ],
        audio: [
          "-metadata:s:a", "handler_name=Core Media Audio",
          "-metadata:s:a", `creation_time=${creationTime}`,
          "-metadata:s:a", "language=und",
          "-metadata:s:a", "vendor_id=appl",
        ],
        brand: "isom",
      };
    }

    default:
      return buildMetadataProfile("capcut");
  }
}

function getMetadataArgs(profile: MetadataProfile | MetadataProfile[]): { args: string[]; brand: string } {
  const profiles = Array.isArray(profile) ? profile : [profile];

  let chosenProfile: string;
  if (profiles.includes("random") || profiles[0] === "random") {
    const options = ["capcut", "snapchat", "iphone"];
    chosenProfile = pickRandom(options);
  } else {
    chosenProfile = profiles[0];
  }

  const meta = buildMetadataProfile(chosenProfile);

  // Strip ALL existing metadata first, then inject fresh
  const args = [
    "-map_metadata", "-1",
    ...meta.format,
    ...meta.video,
    ...meta.audio,
  ];

  return { args, brand: meta.brand };
}


async function insertPictureFrames(
  videoPath: string,
  imagePaths: string[],
  outputPath: string,
  crf: number,
  mirrorFlash: boolean
) {
  const { stdout } = await execAsync(
    `ffprobe -v quiet -print_format json -show_format -show_streams "${videoPath}"`,
    EXEC_OPTIONS
  );
  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; pix_fmt?: string; avg_frame_rate?: string; r_frame_rate?: string; nb_frames?: string }[];
  };
  const video = (data.streams || []).find((stream) => stream.codec_type === "video");
  const audio = (data.streams || []).some((stream) => stream.codec_type === "audio");
  if (!video?.width || !video.height) throw new Error("Could not read the rendered video.");
  const duration = Number(data.format?.duration || 0);
  const rawRate = video.avg_frame_rate || video.r_frame_rate || "30/1";
  const [num, den] = rawRate.split("/");
  const parsed = den ? Number(num) / Number(den) : Number(num);
  const fps = parsed > 1 && parsed < 240 ? parsed : 30;
  const counted = Number(video.nb_frames || 0);
  const total = counted > 1 ? counted : Math.max(2, Math.round(duration * fps));
  const last = total - 1;
  const lo = Math.min(last, Math.max(0, Math.ceil(last * 0.15)));
  const hi = Math.max(lo, Math.min(last, Math.floor(last * 0.85)));
  const width = evenDim(video.width);
  const height = evenDim(video.height);
  const rate = Number(fps.toFixed(3));

  // Pick frame positions for each flash — ensure they're well separated
  const frames: number[] = [];
  for (let i = 0; i < imagePaths.length; i++) {
    let f: number;
    let attempts = 0;
    do {
      f = lo + Math.floor(Math.random() * (hi - lo + 1));
      attempts++;
    } while (
      frames.some((existing) => Math.abs(existing - f) < Math.max(10, Math.round(total * 0.1))) &&
      attempts < 50
    );
    frames.push(f);
  }
  frames.sort((a, b) => a - b);

  // Insert frames one at a time (each pass adds 1 frame, shifting subsequent positions)
  let current = videoPath;
  const insertedFrames: number[] = [];
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i] + i; // offset by previously inserted frames
    const imgPath = imagePaths[i];
    const shouldMirror = mirrorFlash && Math.random() > 0.5;
    const mirrorFilter = shouldMirror ? "hflip," : "";

    // Spoof the flash image — subtle random edits so it's never pixel-identical
    const spoofBright = (Math.random() * 0.08 - 0.04).toFixed(3);   // ±0.04
    const spoofContrast = (0.96 + Math.random() * 0.08).toFixed(3);  // 0.96-1.04
    const spoofSat = (0.95 + Math.random() * 0.10).toFixed(3);       // 0.95-1.05
    const spoofHue = Math.floor(Math.random() * 10 - 5);             // ±5 degrees
    // Slight overcrop then scale back — shifts pixel data so hash is different
    const cropPx = Math.floor(Math.random() * 6) + 2; // 2-7px crop off each edge
    const spoofCropW = width - cropPx * 2;
    const spoofCropH = height - cropPx * 2;
    const spoofFilter = [
      `eq=brightness=${spoofBright}:contrast=${spoofContrast}:saturation=${spoofSat}`,
      spoofHue !== 0 ? `hue=h=${spoofHue}` : "",
    ].filter(Boolean).join(",");

    const tmpOut = i < frames.length - 1
      ? outputPath.replace(/\.mp4$/, `_flash${i}.mp4`)
      : outputPath;
    const graph = [
      `[0:v]format=yuv420p,select='lt(n,${frame})',setpts=PTS-STARTPTS[pre]`,
      `[0:v]format=yuv420p,select='gt(n,${frame})',setpts=PTS-STARTPTS[post]`,
      `[1:v]scale=${width + cropPx * 2}:${height + cropPx * 2}:force_original_aspect_ratio=increase,crop=${spoofCropW}:${spoofCropH},scale=${width}:${height},setsar=1,${mirrorFilter}${spoofFilter},format=yuv420p,fps=${rate},trim=end_frame=1,setpts=PTS-STARTPTS[one]`,
      `[pre][one][post]concat=n=3:v=1:a=0,format=yuv420p[v]`,
    ].join(";");
    const audioMap = audio ? `-map 0:a:0 -c:a copy` : "-an";
    await execAsync(
      `ffmpeg -y -i "${current}" -i "${imgPath}" -filter_complex "${graph}" -map "[v]" ${audioMap} ` +
        `${h264EncodeArgs({ crf, tune: "zerolatency" })} -movflags +faststart "${tmpOut}"`,
      EXEC_OPTIONS
    );
    current = tmpOut;
    insertedFrames.push(frames[i]);
  }
  return insertedFrames;
}

async function applyPunchZooms(videoPath: string, outputPath: string, crf: number) {
  const { stdout } = await execAsync(
    `ffprobe -v quiet -print_format json -show_format -show_streams "${videoPath}"`,
    EXEC_OPTIONS
  );
  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  const video = (data.streams || []).find((stream) => stream.codec_type === "video");
  const audio = (data.streams || []).some((stream) => stream.codec_type === "audio");
  const width = video?.width || 0;
  const height = video?.height || 0;
  const duration = Number(data.format?.duration || 0);
  if (width < 2 || height < 2 || !(duration > 0)) throw new Error("Could not read the rendered video.");
  const zooms = planPunchZooms(duration);
  if (zooms.length === 0) return false;
  const graphPath = `${outputPath}.txt`;
  await writeFile(graphPath, `[0:v]${punchZoomFilter(width, height, zooms)}[v]`);
  const audioMap = audio ? `-map 0:a:0 -c:a copy` : "-an";
  await execAsync(
    `ffmpeg -y -i "${videoPath}" -filter_complex_script "${graphPath}" -map "[v]" ${audioMap} ` +
      `${h264EncodeArgs({ crf, tune: "zerolatency" })} -movflags +faststart "${outputPath}"`,
    EXEC_OPTIONS
  );
  console.info(
    `[process] punch zoom ${zooms.map((zoom) => `${zoom.start.toFixed(2)}s x${zoom.peak.toFixed(3)}`).join(", ")}`
  );
  return true;
}

async function applySplitZoom(videoPath: string, outputPath: string, crf: number) {
  const { stdout } = await execAsync(
    `ffprobe -v quiet -print_format json -show_format -show_streams "${videoPath}"`,
    EXEC_OPTIONS
  );
  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number; r_frame_rate?: string }[];
  };
  const video = (data.streams || []).find((s) => s.codec_type === "video");
  const hasAudio = (data.streams || []).some((s) => s.codec_type === "audio");
  const width = video?.width || 0;
  const height = video?.height || 0;
  const duration = Number(data.format?.duration || 0);
  if (width < 2 || height < 2 || !(duration > 0.5)) return false;

  const params = randomSplitZoomParams();
  const { filterGraph, log } = buildSplitZoomFilter(width, height, duration, hasAudio, params);

  const graphPath = `${outputPath}.splitzoom.txt`;
  await writeFile(graphPath, filterGraph);

  const audioMap = hasAudio ? `-map "[a]"` : "-an";
  await execAsync(
    `ffmpeg -y -i "${videoPath}" -filter_complex_script "${graphPath}" ` +
      `-map "[v]" ${audioMap} ` +
      `${h264EncodeArgs({ crf: Math.max(crf - 4, 16) })} -movflags +faststart "${outputPath}"`,
    EXEC_OPTIONS
  );
  console.info(`[process] split zoom reframe: ${log}`);
  return true;
}

// Generate ASS subtitle file from word-level timestamps
function generateASS(captions: CaptionConfig, videoWidth: number, videoHeight: number): string {
  const style = captions.style;
  const pos = captions.position;

  // Font size based on video height
  const sizeMap = { small: Math.round(videoHeight * 0.035), medium: Math.round(videoHeight * 0.05), large: Math.round(videoHeight * 0.065) };
  const fontSize = sizeMap[captions.fontSize] || sizeMap.medium;

  // Vertical position: ASS uses margin from bottom
  const marginV = pos === "bottom" ? Math.round(videoHeight * 0.08) : pos === "center" ? Math.round(videoHeight * 0.4) : Math.round(videoHeight * 0.85);

  // Style definitions for each caption look
  let primaryColour = "&H00FFFFFF"; // white
  let outlineColour = "&H00000000"; // black
  let outline = 3;
  let shadow = 0;
  let bold = 1;
  let fontName = "Arial";

  switch (style) {
    case "bold-white":
      primaryColour = "&H00FFFFFF";
      outlineColour = "&H00000000";
      outline = 4;
      shadow = 0;
      bold = 1;
      fontName = "Impact";
      break;
    case "yellow-pop":
      primaryColour = "&H0000FFFF"; // yellow in ASS BGR
      outlineColour = "&H00000000";
      outline = 4;
      shadow = 0;
      bold = 1;
      fontName = "Impact";
      break;
    case "minimal":
      primaryColour = "&H00FFFFFF";
      outlineColour = "&H00000000";
      outline = 2;
      shadow = 0;
      bold = 0;
      fontName = "Arial";
      break;
    case "shadow":
      primaryColour = "&H00FFFFFF";
      outlineColour = "&H00000000";
      outline = 0;
      shadow = 4;
      bold = 1;
      fontName = "Arial";
      break;
    case "outline":
      primaryColour = "&H00FFFFFF";
      outlineColour = "&H005A32C8"; // purple-ish
      outline = 5;
      shadow = 0;
      bold = 1;
      fontName = "Impact";
      break;
  }

  // ASS header
  let ass = `[Script Info]
ScriptType: v4.00+
PlayResX: ${videoWidth}
PlayResY: ${videoHeight}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontName},${fontSize},${primaryColour},&H000000FF,${outlineColour},&H80000000,${bold},0,0,0,100,100,0,0,1,${outline},${shadow},2,40,40,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  // Group words into chunks of ~3-5 words for readable caption blocks
  const words = captions.words;
  const chunks: { text: string; start: number; end: number }[] = [];
  let i = 0;
  while (i < words.length) {
    const chunkSize = Math.min(3 + Math.floor(Math.random() * 2), words.length - i); // 3-4 words per chunk
    const chunk = words.slice(i, i + chunkSize);
    let text = chunk.map((w) => w.word).join(" ");
    if (captions.allCaps) text = text.toUpperCase();
    chunks.push({
      text,
      start: chunk[0].start,
      end: chunk[chunk.length - 1].end,
    });
    i += chunkSize;
  }

  // Add dialogue lines
  for (const chunk of chunks) {
    const startH = Math.floor(chunk.start / 3600);
    const startM = Math.floor((chunk.start % 3600) / 60);
    const startS = chunk.start % 60;
    const endH = Math.floor(chunk.end / 3600);
    const endM = Math.floor((chunk.end % 3600) / 60);
    const endS = chunk.end % 60;

    const startTime = `${startH}:${String(startM).padStart(2, "0")}:${startS.toFixed(2).padStart(5, "0")}`;
    const endTime = `${endH}:${String(endM).padStart(2, "0")}:${endS.toFixed(2).padStart(5, "0")}`;

    ass += `Dialogue: 0,${startTime},${endTime},Default,,0,0,0,,${chunk.text}\n`;
  }

  return ass;
}

// Process segments in parallel batches to avoid overwhelming the server
async function processInBatches<T>(
  items: T[],
  fn: (item: T, index: number) => Promise<void>,
  concurrency: number
): Promise<void> {
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    await Promise.all(batch.map((item, batchIdx) => fn(item, i + batchIdx)));
  }
}

export async function POST(req: NextRequest) {
  let tmpDir: string | undefined;
  let chargedUserId: string | undefined;
  let creditSource: CreditSource | null = null;

  try {
    // Auth check — try session first, fall back to JWT
    let userId: string | undefined;

    const session = await getServerSession(authOptions);
    if (session?.user) {
      userId = (session.user as { id?: string }).id;
    }

    if (!userId) {
      const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET || "uniq-social-dev-secret-change-in-prod" });
      if (token?.id) userId = token.id as string;
    }

    // Try API key auth as third fallback
    if (!userId) {
      const authHeader = req.headers.get("authorization");
      if (authHeader?.startsWith("Bearer us_")) {
        const apiKey = await prisma.apiKey.findUnique({
          where: { key: authHeader.slice(7) },
          select: { userId: true, id: true },
        });
        if (apiKey) {
          userId = apiKey.userId;
          // Update last used timestamp (fire and forget)
          prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsed: new Date() } }).catch(() => {});
        }
      }
    }

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Rate limit: 30 requests per minute per user
    const rl = rateLimit(`process:${userId}`, 60000, 30);
    if (!rl.ok) {
      return NextResponse.json({ error: "Too many requests. Please wait a moment." }, { status: 429 });
    }
    // Deduct 1 credit
    creditSource = await deductCredits(userId, 1);
    if (!creditSource) {
      return NextResponse.json({ error: "Insufficient credits" }, { status: 402 });
    }
    chargedUserId = userId;

    const formData = await req.formData();
    const configStr = formData.get("config") as string;
    const uploadId = formData.get("uploadId") as string | null;

    const config: ProcessingConfig = configStr
      ? JSON.parse(configStr)
      : {
          trimMin: 0.3,
          trimMax: 0.7,
          cutsMin: 3,
          cutsMax: 7,
          zoomMin: 1,
          zoomMax: 7,
          grain: true,
          grainIntensity: 3,
          sharpen: true,
          sharpenAmount: 0.3,
          mirror: true,
          metadata: "random",
          thumbnailRandomise: false,
          hiddenEmoji: true,
          speedShift: true,
          cropOffset: true,
          hueShift: true,
          audioPitchShift: true,
          audioNoiseFloor: true,
          colourChannelShift: true,
          encodingProfileRandom: true,
          audioBitrateRandom: true,
          durationPad: true,
          borderPad: true,
          frameRateShift: true,
          noiseSeed: true,
          gopScatter: true,
          chromaJitter: true,
          resolutionShift: true,
          colourGrade: true,
          spatialShift: true,
          firstFrameHammer: true,
          evolvedFlash: false,
          slowMoSection: false,
          subtleFilter: false,
          reframeZoom: true,
        };

    const jobId = randomUUID();
    tmpDir = path.join("/tmp", "uniq-processing", jobId);
    await mkdir(tmpDir, { recursive: true });

    let inputPath: string;
    let origFileName = "unknown";
    const picturePaths: string[] = [];
    let allFlashPaths: string[] = [];

    if (uploadId) {
      // Copy files from pre-uploaded directory (no re-upload needed)
      const uploadDir = path.join("/tmp", "uniq-uploads", uploadId);
      const { readdir, copyFile, readFile: readFileFs } = await import("fs/promises");
      // Wait for manifest — upload endpoint writes files in the background
      for (let attempt = 0; attempt < 60; attempt++) {
        const manifestExists = await readFileFs(path.join(uploadDir, "manifest.json"), "utf-8").then(() => true).catch(() => false);
        if (manifestExists) break;
        await new Promise(r => setTimeout(r, 500));
      }
      const files = await readdir(uploadDir).catch(() => [] as string[]);
      if (files.length === 0) {
        await refundCredits(userId, 1, creditSource).catch(() => {});
        creditSource = null;
        return NextResponse.json({ error: "Upload expired or not found. Please re-upload." }, { status: 400 });
      }
      // Find the input video
      const inputFile = files.find(f => f.startsWith("input"));
      if (!inputFile) {
        await refundCredits(userId, 1, creditSource).catch(() => {});
        creditSource = null;
        return NextResponse.json({ error: "Video not found in upload." }, { status: 400 });
      }
      inputPath = path.join(tmpDir, inputFile);
      origFileName = inputFile;
      await copyFile(path.join(uploadDir, inputFile), inputPath);
      // Copy flash images
      if (config.pictureFlash) {
        // Check which flash images to use from the picIndices field (set by frontend)
        const picIndices: number[] = config.picIndices || [];
        if (picIndices.length > 0) {
          for (const pi of picIndices) {
            const flashFile = files.find(f => f.startsWith(`flash${pi}`));
            if (flashFile) {
              const dest = path.join(tmpDir, flashFile);
              await copyFile(path.join(uploadDir, flashFile), dest);
              picturePaths.push(dest);
            }
          }
        } else {
          // Fallback: copy all flash images
          const flashFiles = files.filter(f => f.startsWith("flash")).sort();
          for (const ff of flashFiles) {
            const dest = path.join(tmpDir, ff);
            await copyFile(path.join(uploadDir, ff), dest);
            picturePaths.push(dest);
          }
        }
        if (picturePaths.length === 0) {
          throw new Error("Add a jpg, png, or webp for picture flash.");
        }
      }
    } else {
      // Original flow: stream files from the request
      const file = formData.get("video") as File;
      if (!file) {
        await refundCredits(userId, 1, creditSource).catch(() => {});
        creditSource = null;
        return NextResponse.json({ error: "No video file provided" }, { status: 400 });
      }
      origFileName = file.name;
      inputPath = path.join(tmpDir, `input${path.extname(file.name)}`);
      await streamToDisk(file, inputPath);

      if (config.pictureFlash) {
        const pictureUploads: UploadPart[] = [];
        const legacy = asUpload(formData.get("picture"));
        if (legacy && legacy.size > 0) pictureUploads.push(legacy);
        for (let pi = 0; pi < 10; pi++) {
          const pic = asUpload(formData.get(`picture${pi}`));
          if (pic && pic.size > 0) pictureUploads.push(pic);
        }
        if (pictureUploads.length === 0) {
          throw new Error("Add a jpg, png, or webp for picture flash.");
        }
        // Save ALL images to disk (for reuse by later copies)
        allFlashPaths = [];
        for (let pi = 0; pi < pictureUploads.length; pi++) {
          const picture = pictureUploads[pi];
          if (picture.size > 25 * 1024 * 1024) throw new Error("Picture must be 25 MB or smaller.");
          const mime = picture.type.toLowerCase();
          const mimeOk = mime === "image/jpeg" || mime === "image/png" || mime === "image/webp";
          const nameOk = /\.(jpe?g|png|webp)$/i.test(picture.name);
          if (!mimeOk || !nameOk) throw new Error("Picture must be a jpg, png, or webp.");
          const ext = /\.png$/i.test(picture.name) ? ".png" : /\.webp$/i.test(picture.name) ? ".webp" : ".jpg";
          const pPath = path.join(tmpDir, `flash${pi}${ext}`);
          await streamToDisk(picture, pPath);
          allFlashPaths.push(pPath);
        }
        // If picIndices specified, only use those images for THIS copy's processing
        const picIndices: number[] = config.picIndices || [];
        if (picIndices.length > 0) {
          for (const pi of picIndices) {
            if (pi < allFlashPaths.length) {
              picturePaths.push(allFlashPaths[pi]);
            }
          }
          // Fallback: if none matched, use first image
          if (picturePaths.length === 0) picturePaths.push(allFlashPaths[0]);
        } else {
          // No picIndices: use all images (legacy behavior)
          picturePaths.push(...allFlashPaths);
        }
      }
    }

    // If this is a direct upload (no uploadId), save files for reuse by later copies
    let generatedUploadId: string | undefined;
    if (!uploadId) {
      const { copyFile: cpFile } = await import("fs/promises");
      generatedUploadId = randomUUID();
      const reuseDir = path.join("/tmp", "uniq-uploads", generatedUploadId);
      await mkdir(reuseDir, { recursive: true });
      // Copy video
      await cpFile(inputPath, path.join(reuseDir, path.basename(inputPath)));
      // Copy ALL flash images (not just this copy's) so later copies can find theirs
      const flashesToSave = allFlashPaths.length > 0 ? allFlashPaths : picturePaths;
      for (const pp of flashesToSave) {
        await cpFile(pp, path.join(reuseDir, path.basename(pp)));
      }
      // Write manifest
      const { writeFile: wf } = await import("fs/promises");
      await wf(path.join(reuseDir, "manifest.json"), JSON.stringify({ video: path.basename(inputPath), pictures: flashesToSave.map(p => path.basename(p)), ready: true }));
      // Auto-cleanup after 30 minutes
      setTimeout(async () => {
        const { rm } = await import("fs/promises");
        rm(reuseDir, { recursive: true, force: true }).catch(() => {});
      }, 30 * 60 * 1000);
    }

    createProcessJob(jobId, userId);
    void (async () => {
    try {
    updateProcessJob(jobId, { status: "processing", progress: 5, stage: "Analysing video" });
    // Get video info
    const { stdout: probeOut } = await execAsync(
      `ffprobe -v quiet -print_format json -show_format -show_streams "${inputPath}"`,
      EXEC_OPTIONS
    );
    const probeData = JSON.parse(probeOut);
    const duration = parseFloat(probeData.format.duration);
    let origW = 1080,
      origH = 1920;

    let origFps = 30;
    let audioRate = 48000;
    let videoStreamDur = 0;
    let audioStreamDur = 0;
    const streamDurations: number[] = [];
    let sawVideo = false;
    for (const stream of probeData.streams || []) {
      const streamDur = parseFloat(stream.duration || "0");
      if (streamDur > 0) streamDurations.push(streamDur);
      if (stream.codec_type === "audio") {
        const rate = parseInt(stream.sample_rate, 10);
        if (rate > 0) audioRate = rate;
        if (streamDur > audioStreamDur) audioStreamDur = streamDur;
      }
      if (stream.codec_type === "video" && streamDur > videoStreamDur) videoStreamDur = streamDur;
      if (stream.codec_type === "video" && !sawVideo) {
        sawVideo = true;
        origW = evenDim(parseInt(stream.width, 10));
        origH = evenDim(parseInt(stream.height, 10));
        // Parse frame rate — r_frame_rate is e.g. "30/1" or "30000/1001"
        if (stream.r_frame_rate) {
          const parts = stream.r_frame_rate.split("/");
          const fpsVal = parts.length === 2 ? parseInt(parts[0]) / parseInt(parts[1]) : parseFloat(parts[0]);
          if (fpsVal > 0 && fpsVal < 120) origFps = fpsVal;
        }
      }
    }
    let packetEnd = 0;
    try {
      const { stdout: packetOut } = await execAsync(
        `ffprobe -v error -select_streams a:0 -show_entries packet=pts_time,duration_time -of csv=p=0 "${inputPath}"`,
        EXEC_OPTIONS
      );
      packetEnd = packetEndFromCsv(packetOut);
    } catch { /* duration fields still cover a normal file */ }
    const mediaEnd = mediaEndSeconds(duration, [...streamDurations, packetEnd]);
    console.info(
      `[process] ${jobId} input video=${videoStreamDur.toFixed(3)}s audio=${Math.max(audioStreamDur, packetEnd).toFixed(3)}s format=${Number.isFinite(duration) ? duration.toFixed(3) : "0"}s sampleRate=${audioRate}`
    );

    // === Hash source video for history tracking ===
    const { readFile } = await import("fs/promises");
    const inputBuf = await readFile(inputPath);
    const sourceHash = createHash("sha256").update(inputBuf).digest("hex");

    // === Fingerprint-breaking: re-encode with different params ===
    // Re-encoding alone completely changes the video bitstream.
    // Tiny invisible tweaks to brightness/contrast/saturation shift the DCT hash.
    // NO speed changes, NO intro frames, NO pixel padding — just clean re-encode.
    // Anti-detection: speed shift — 0.5-1.5% tempo change breaks frame timing fingerprints
    const speedFactor = config.speedShift ? parseFloat(rand(0.985, 1.015).toFixed(4)) : 1.0;
    // Stronger colour shifts — enough to change perceptual hash but not visible
    const brightnessDelta = parseFloat(rand(-0.03, 0.03).toFixed(4));
    const contrastDelta = parseFloat(rand(0.97, 1.03).toFixed(4));
    const saturationDelta = parseFloat(rand(0.97, 1.03).toFixed(4));
    // CRF 20-23: good quality without bloating the file. CapCut exports at ~1.6 Mbps
    // but CRF 26-28 was too aggressive and visibly degraded quality. This range gives
    // ~3-5 Mbps at 1080p — small enough that IG doesn't crush it, sharp enough to look good.
    const crfValue = Math.floor(rand(20, 24));
    const gopSize = Math.floor(rand(24, 72));
    // Anti-detection: hue shift — ±3° colour rotation alters frame colour hashes
    const hueRotation = config.hueShift ? parseFloat(rand(-3, 3).toFixed(2)) : 0;
    const gammaShift = parseFloat(rand(0.98, 1.02).toFixed(3));
    // Anti-detection: crop offset — ±12px spatial shift changes position hash
    const cropOffsetX = config.cropOffset ? Math.floor(rand(-12, 12)) : 0;
    const cropOffsetY = config.cropOffset ? Math.floor(rand(-12, 12)) : 0;
    const introFadeDuration = 0;

    // Anti-detection: audio pitch shift — ±4% sample rate change (still imperceptible, but
    // pushes past the tolerance window of Chromaprint/AcoustID fingerprinting algorithms)
    const audioPitchFactor = config.audioPitchShift ? parseFloat(rand(0.96, 1.04).toFixed(4)) : 1.0;

    // Anti-detection: colour channel shift — independent R/G/B level adjustments via colorchannelmixer
    const ccmRR = config.colourChannelShift ? parseFloat(rand(0.99, 1.01).toFixed(4)) : 1.0;
    const ccmGG = config.colourChannelShift ? parseFloat(rand(0.99, 1.01).toFixed(4)) : 1.0;
    const ccmBB = config.colourChannelShift ? parseFloat(rand(0.99, 1.01).toFixed(4)) : 1.0;

    // Anti-detection: encoding profile randomisation — main/high only (baseline removed:
    // it disables B-frames which is a detectable signature for phone-shot content)
    const h264Profiles = ["main", "high"];
    const h264Profile = config.encodingProfileRandom ? pickRandom(h264Profiles) : "high";

    // Anti-detection: audio bitrate randomisation — 96k to 192k
    const audioBitrates = [96, 112, 128, 144, 160, 192];
    const audioBitrate = config.audioBitrateRandom ? pickRandom(audioBitrates) : 128;

    // Anti-detection: audio EQ adjustments — high/low pass + mid-band EQ
    // Wider ranges scramble frequency-domain fingerprinting
    const audioHighpass = config.audioNoiseFloor ? Math.floor(rand(20, 55)) : 0;
    const audioLowpass = config.audioNoiseFloor ? Math.floor(rand(16500, 19000)) : 0;
    // Mid-band EQ: random boost/cut at a random frequency between 800-4000Hz
    const audioEqFreq = config.audioNoiseFloor ? Math.floor(rand(800, 4000)) : 0;
    const audioEqGain = config.audioNoiseFloor ? parseFloat(rand(-2.5, 2.5).toFixed(1)) : 0;

    // Anti-detection v2: frame rate micro-shift — ±0.5% fps change breaks temporal hash
    const fpsShift = config.frameRateShift ? parseFloat(rand(-0.15, 0.15).toFixed(3)) : 0;

    // Anti-detection v2: noise seed — unique random seed per copy so grain pattern is never repeated
    const noiseSeedVal = config.noiseSeed ? Math.floor(rand(1, 999999)) : 0;

    // Anti-detection v3: resolution micro-shift — change dimensions by ±4-14px then scale back
    // Forces full pixel re-interpolation, completely changes perceptual hash
    // Wide range ensures each copy lands at a different intermediate resolution
    const resShiftX = config.resolutionShift ? Math.floor(rand(4, 14)) * (Math.random() > 0.5 ? 1 : -1) : 0;
    const resShiftY = config.resolutionShift ? Math.floor(rand(4, 14)) * (Math.random() > 0.5 ? 1 : -1) : 0;

    // Anti-detection v3: colour grading — subtle curves-style adjustment
    // Kept subtle so colour doesn't look off — hash differentiation comes from
    // resolution shift + spatial shift which are invisible
    const gradeR = config.colourGrade ? parseFloat(rand(-0.015, 0.015).toFixed(4)) : 0;
    const gradeG = config.colourGrade ? parseFloat(rand(-0.015, 0.015).toFixed(4)) : 0;
    const gradeB = config.colourGrade ? parseFloat(rand(-0.015, 0.015).toFixed(4)) : 0;
    const gradeShadow = config.colourGrade ? parseFloat(rand(0.985, 1.015).toFixed(4)) : 1;
    const gradeHighlight = config.colourGrade ? parseFloat(rand(0.985, 1.015).toFixed(4)) : 1;

    // Anti-detection v3: spatial displacement — shift entire frame by random pixels then crop back
    // Different from cropOffset — this shifts the actual pixel data, not the crop window
    // Wide range ensures copies differ significantly from each other
    const spatialDx = config.spatialShift ? Math.floor(rand(4, 16)) * (Math.random() > 0.5 ? 1 : -1) : 0;
    const spatialDy = config.spatialShift ? Math.floor(rand(4, 16)) * (Math.random() > 0.5 ? 1 : -1) : 0;

    // Random parameters
    const startTrim = Math.min(parseFloat(rand(config.trimMin, config.trimMax).toFixed(3)), Math.max(0, mediaEnd - 0.4));
    const endTrim = config.trimEnd ? Math.min(config.trimEnd, 0.15) : 0; // tiny trim off the end (max 0.15s)
    const zoomPct = parseFloat(rand(config.zoomMin, config.zoomMax).toFixed(2));
    // Trim opening and optionally a tiny bit off the end
    const effectiveDuration = Math.max(0.2, mediaEnd - startTrim - endTrim);

    // Generate random cut points in the middle, never in the closing words
    const numCuts = Math.floor(rand(config.cutsMin, config.cutsMax + 1));
    const cutPoints: number[] = [];
    if (effectiveDuration > 1.5) {
      for (let i = 0; i < numCuts; i++) {
        cutPoints.push(parseFloat(rand(0.4, effectiveDuration - 0.4).toFixed(3)));
      }
    }
    const uniqueCuts = Array.from(new Set(cutPoints)).sort((a, b) => a - b);
    const segments = planKeptSegments(effectiveDuration, uniqueCuts);

    // Zoom crop values
    const zoomFactor = 1 + zoomPct / 100;
    let cropW = Math.floor(origW / zoomFactor);
    let cropH = Math.floor(origH / zoomFactor);
    cropW = cropW - (cropW % 2);
    cropH = cropH - (cropH % 2);
    const cropX = Math.max(0, Math.min(origW - cropW, Math.floor((origW - cropW) / 2) + cropOffsetX));
    const cropY = Math.max(0, Math.min(origH - cropH, Math.floor((origH - cropH) / 2) + cropOffsetY));

    // Build filter chain
    let vf = `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${origW}:${origH}`;
    if (config.mirror) vf += ",hflip";
    if (config.grain) {
      const seedArg = config.noiseSeed && noiseSeedVal > 0 ? `:all_seed=${noiseSeedVal}` : "";
      vf += `,noise=alls=${config.grainIntensity}:allf=t${seedArg}`;
    }
    if (config.sharpen) vf += `,unsharp=3:3:${config.sharpenAmount}:3:3:0.0`;
    vf += `,eq=brightness=${brightnessDelta}:contrast=${contrastDelta}:saturation=${saturationDelta}:gamma=${gammaShift}`;
    if (hueRotation !== 0) vf += `,hue=h=${hueRotation}`;
    // Anti-detection: independent RGB channel shifts — changes colour fingerprint without visible effect
    if (config.colourChannelShift) vf += `,colorchannelmixer=rr=${ccmRR}:gg=${ccmGG}:bb=${ccmBB}`;
    // Anti-detection v3: colour grading — curves-style shadow/highlight split-tone
    // Adjusts shadows and highlights independently, much more effective than flat hue at breaking pHash
    if (config.colourGrade) {
      vf += `,curves=r='0/0 0.25/${(0.25 + gradeR * gradeShadow).toFixed(4)} 0.75/${(0.75 + gradeR * gradeHighlight).toFixed(4)} 1/1'` +
            `:g='0/0 0.25/${(0.25 + gradeG * gradeShadow).toFixed(4)} 0.75/${(0.75 + gradeG * gradeHighlight).toFixed(4)} 1/1'` +
            `:b='0/0 0.25/${(0.25 + gradeB * gradeShadow).toFixed(4)} 0.75/${(0.75 + gradeB * gradeHighlight).toFixed(4)} 1/1'`;
    }
    // Anti-detection v3: resolution micro-shift — scale to slightly different res then back
    // Forces full bilinear interpolation of every pixel, completely alters DCT coefficients
    if (config.resolutionShift) {
      const tmpW = origW + resShiftX;
      const tmpH = origH + resShiftY;
      // Ensure even dimensions
      const evenTmpW = tmpW - (tmpW % 2);
      const evenTmpH = tmpH - (tmpH % 2);
      vf += `,scale=${evenTmpW}:${evenTmpH}:flags=lanczos,scale=${origW}:${origH}:flags=lanczos`;
    }

    // Slow-mo section: pick one random segment to slow to 0.9x
    // This makes it feel like a manual CapCut edit (they'd slow a small section to 0.9x)
    const slowMoSegIndex = config.slowMoSection && segments.length > 1
      ? Math.floor(rand(0, segments.length))
      : -1;

    // === SPEED OPTIMISATION 1: Process segments in PARALLEL (3 at a time) ===
    updateProcessJob(jobId, { progress: 10, stage: "Splitting & encoding segments" });
    const segFiles: string[] = new Array(segments.length);

    await processInBatches(
      segments,
      async ([segStart, segEnd], i) => {
        const segPath = path.join(tmpDir!, `seg_${i}.mp4`);
        const srcStart = startTrim + segStart;
        const srcEnd = startTrim + segEnd;
        const isLast = i === segments.length - 1;
        const window = sourceWindowFilters(srcStart, isLast ? null : srcEnd);

        // === SPEED OPTIMISATION 2: Use veryfast preset (not ultrafast — ultrafast disables CABAC/B-frames, making profile effectively Constrained Baseline) with randomised CRF/GOP ===
        // Slow-mo: if this is the chosen segment, combine 0.9x with the existing speed factor
        const segSpeed = i === slowMoSegIndex ? speedFactor * 0.9 : speedFactor;
        const speedVf = segSpeed !== 1.0 ? `,setpts=${(1 / segSpeed).toFixed(6)}*PTS` : "";
        const videoFilter = ensureYuv420(`${window.video},${vf}${speedVf}`);

        // Build audio filter chain. Trim in source time first, then pitch and speed.
        const afFilters: string[] = [window.audio];
        const audioTempo = segSpeed / (audioPitchFactor !== 1.0 ? audioPitchFactor : 1);
        if (audioPitchFactor !== 1.0) {
          afFilters.push(`asetrate=${audioRate}*${audioPitchFactor.toFixed(4)}`);
          afFilters.push(`aresample=${audioRate}`);
        }
        if (Math.abs(audioTempo - 1) > 0.0001) afFilters.push(`atempo=${audioTempo.toFixed(4)}`);
        // Anti-detection: EQ shift — high/low pass + mid-band EQ alters frequency fingerprint
        if (audioHighpass > 0) afFilters.push(`highpass=f=${audioHighpass}`);
        if (audioLowpass > 0) afFilters.push(`lowpass=f=${audioLowpass}`);
        if (audioEqFreq > 0 && audioEqGain !== 0) afFilters.push(`equalizer=f=${audioEqFreq}:t=q:w=1.5:g=${audioEqGain}`);
        const afArg = afFilters.length > 0 ? `-af "${afFilters.join(",")}" ` : "";

        const segGop = config.gopScatter ? Math.floor(rand(24, 72)) : gopSize;
        const fpsOut = fpsShift !== 0 ? origFps + fpsShift : null;

        await execAsync(
          `ffmpeg -y -i "${inputPath}" -map 0:v:0 -map 0:a:0? ` +
            `-vf "${videoFilter}" ${afArg}${h264EncodeArgs({ crf: crfValue, profile: h264Profile, gop: segGop, fps: fpsOut })} ` +
            `-c:a aac -b:a ${audioBitrate}k -threads 2 "${segPath}"`,
          EXEC_OPTIONS
        );
        const segDur = await probeAV(segPath);
        console.info(
          `[process] ${jobId} segment ${i + 1}/${segments.length} src=${srcStart.toFixed(3)}-${isLast ? "eof" : srcEnd.toFixed(3)} video=${segDur.video.toFixed(3)}s audio=${segDur.audio.toFixed(3)}s`
        );
        segFiles[i] = segPath;
      },
      3 // Process 3 segments concurrently
    );
    updateProcessJob(jobId, { progress: 40, stage: "Joining segments" });

    // Concat segments (stream copy — instant)
    const concatPath = path.join(tmpDir, "concat.txt");
    const concatContent = segFiles.map((f) => `file '${f}'`).join("\n");
    await writeFile(concatPath, concatContent);

    const outputPath = path.join(tmpDir, "output.mp4");

    // === SPEED OPTIMISATION 3: Apply metadata with stream copy, NOT re-encode ===
    // Previously this did a FULL re-encode just to add metadata tags — insane.
    // Now we concat + apply metadata in a single pass with -c copy.
    const { args: metadataArgs } = getMetadataArgs(config.metadata);
    const quotedMetadataArgs = metadataArgs.map((arg) => {
      if (arg.includes("=") && arg.includes(" ")) {
        const eqIndex = arg.indexOf("=");
        const key = arg.substring(0, eqIndex);
        const value = arg.substring(eqIndex + 1);
        return `${key}="${value}"`;
      }
      if (!arg.startsWith("-") && arg.includes(" ")) {
        return `"${arg}"`;
      }
      return arg;
    });

    // Concat segments with stream copy + metadata
    // -f mp4 ensures proper MP4 container; isom brand + compatible_brands for iOS Camera Roll
    await execAsync(
      `ffmpeg -y -f concat -safe 0 -i "${concatPath}" ` +
        `-c copy -f mp4 -disposition:v default -disposition:a default ` +
        `${quotedMetadataArgs.join(" ")} -brand isom -movflags +faststart "${outputPath}"`,
      EXEC_OPTIONS
    );

    // === MEGA PASS: overlay + border + spatial + hammer + audio noise +
    //     chroma jitter + duration pad + captions + thumbnail + 4K upscale + 30fps
    //     ALL in ONE single ffmpeg command via filter_complex.
    //     Previously 3 separate encode passes — now 1.
    //     Same filters, same parameters, same bypass — just fewer ffmpeg calls.
    //     Picture flash and keyframe zoom stay separate (they use concat/zoompan filter_complex).

    updateProcessJob(jobId, { progress: 50, stage: "Applying filters & upscaling" });

    // The video track on an iPhone file often ends before the last audio packet.
    // Later filters must use the packet end, not the shorter video duration.
    let concatVideoDur = 0;
    let voiceEnd = 0;
    let concatHasAudio = false;
    try {
      const { stdout: concatProbe } = await execAsync(
        `ffprobe -v quiet -print_format json -show_format -show_streams "${outputPath}"`,
        EXEC_OPTIONS
      );
      const concatData = JSON.parse(concatProbe);
      const formatDur = parseFloat(concatData.format?.duration || "0") || 0;
      for (const stream of concatData.streams || []) {
        const streamDur = parseFloat(stream.duration || "0") || 0;
        if (stream.codec_type === "video" && streamDur > 0) concatVideoDur = streamDur;
        if (stream.codec_type === "audio") {
          concatHasAudio = true;
          if (streamDur > voiceEnd) voiceEnd = streamDur;
        }
      }
      if (formatDur > voiceEnd) voiceEnd = formatDur;
      if (concatHasAudio) {
        const { stdout: packetOut } = await execAsync(
          `ffprobe -v error -select_streams a:0 -show_entries packet=pts_time,duration_time -of csv=p=0 "${outputPath}"`,
          EXEC_OPTIONS
        );
        voiceEnd = Math.max(voiceEnd, packetEndFromCsv(packetOut));
      }
    } catch { /* fall back to the planned timeline */ }
    if (!(voiceEnd > 0)) voiceEnd = effectiveDuration;
    if (!(concatVideoDur > 0)) concatVideoDur = voiceEnd;

    // --- Build video filter chain ---
    const megaVfParts: string[] = [];

    // Subtle random crop — scale up 3-5% then crop back to original with random offset
    // Changes spatial composition per copy so each has different pixel content
    {
      const cropPct = parseFloat(rand(1.03, 1.05).toFixed(3));
      const scaledW = Math.ceil(origW * cropPct);
      const scaledH = Math.ceil(origH * cropPct);
      const evenScaledW = scaledW + (scaledW % 2);
      const evenScaledH = scaledH + (scaledH % 2);
      const maxOffX = evenScaledW - origW;
      const maxOffY = evenScaledH - origH;
      const offX = Math.floor(rand(0, maxOffX + 1));
      const offY = Math.floor(rand(0, maxOffY + 1));
      megaVfParts.push(`scale=${evenScaledW}:${evenScaledH}:flags=lanczos,crop=${origW}:${origH}:${offX}:${offY}`);
    }

    // Hidden overlay — invisible 2x2 pixel marker
    if (config.hiddenEmoji) {
      const ox = Math.floor(rand(10, origW - 20));
      const oy = Math.floor(rand(10, origH - 20));
      const r = Math.floor(rand(0, 255));
      const g = Math.floor(rand(0, 255));
      const b = Math.floor(rand(0, 255));
      megaVfParts.push(`drawbox=x=${ox}:y=${oy}:w=2:h=2:color=0x${r.toString(16).padStart(2,'0')}${g.toString(16).padStart(2,'0')}${b.toString(16).padStart(2,'0')}@0.03:t=fill`);
    }

    // Border pad — add 1-2px border then crop back
    if (config.borderPad) {
      const padAmt = Math.floor(rand(1, 3));
      const padW = origW + padAmt * 2;
      const padH = origH + padAmt * 2;
      const evenPadW = padW - (padW % 2);
      const evenPadH = padH - (padH % 2);
      megaVfParts.push(`pad=${evenPadW}:${evenPadH}:${padAmt}:${padAmt}:black,crop=${origW}:${origH}:${padAmt}:${padAmt}`);
    }

    // Spatial displacement — shift pixels then crop back
    if (config.spatialShift && (spatialDx !== 0 || spatialDy !== 0)) {
      const absDx = Math.abs(spatialDx);
      const absDy = Math.abs(spatialDy);
      const padL = spatialDx > 0 ? spatialDx : 0;
      const padR = spatialDx < 0 ? absDx : 0;
      const padT = spatialDy > 0 ? spatialDy : 0;
      const padB = spatialDy < 0 ? absDy : 0;
      const paddedW = origW + absDx;
      const paddedH = origH + absDy;
      const evenPaddedW = paddedW + (paddedW % 2);
      const evenPaddedH = paddedH + (paddedH % 2);
      megaVfParts.push(`pad=${evenPaddedW}:${evenPaddedH}:${padL}:${padT}:black,crop=${origW}:${origH}:${padR}:${padB}`);
    }

    // First-frame hammer — heavy transform on first 0.12s
    const hammerBright = config.firstFrameHammer ? parseFloat(rand(-0.08, 0.08).toFixed(4)) : 0;
    const hammerContrast = config.firstFrameHammer ? parseFloat(rand(0.92, 1.08).toFixed(4)) : 1;
    const hammerSat = config.firstFrameHammer ? parseFloat(rand(0.90, 1.10).toFixed(4)) : 1;
    const hammerHue = config.firstFrameHammer ? Math.floor(rand(-12, 12)) : 0;
    if (config.firstFrameHammer) {
      megaVfParts.push(`eq=brightness=${hammerBright}:contrast=${hammerContrast}:saturation=${hammerSat}:enable='lt(t,0.12)'`);
      megaVfParts.push(`hue=h=${hammerHue}:enable='lt(t,0.12)'`);
    }

    // Chroma jitter (420→422→420)
    if (config.chromaJitter) {
      megaVfParts.push("format=yuv422p");
    }

    // Duration pad, plus enough frozen last-frame to cover audio that runs past the video track.
    const startPadMs = config.durationPad ? Math.floor(rand(10, 80)) : 0;
    const endPadMs = config.durationPad ? Math.floor(rand(10, 80)) : 0;
    const holdSec = videoHoldSeconds(concatVideoDur, voiceEnd, endPadMs / 1000);
    if (startPadMs > 0 || holdSec > 0.001) {
      megaVfParts.push(
        `tpad=start_duration=${(startPadMs / 1000).toFixed(3)}:stop_duration=${holdSec.toFixed(3)}:start_mode=clone:stop_mode=clone`
      );
    }

    // Captions burn-in
    if (config.captions?.enabled && config.captions.words?.length > 0) {
      const assContent = generateASS(config.captions, origW, origH);
      const assPath = path.join(tmpDir, "captions.ass");
      await writeFile(assPath, assContent);
      megaVfParts.push(`ass=${assPath}`);
    }

    // Thumbnail randomisation
    if (config.thumbnailRandomise) {
      const hueShift = Math.floor(rand(1, 360));
      megaVfParts.push(`select='if(lt(n\\,2),1,1)'`, `hue=h='if(lt(t,0.08),${hueShift},0)'`);
    }

    // Subtle filter — very slight colour mood shift (~9% strength).
    // CapCut users apply a filter at 9% — barely visible but changes pixel data enough
    // to break perceptual hashing between copies. Uses colorchannelmixer for compatibility.
    if (config.subtleFilter) {
      const filterStyle = pickRandom(["warm", "cool", "vintage"]);
      const s = 0.09; // 9% strength
      switch (filterStyle) {
        case "warm":
          // Warm tint — slight red/green boost, slight blue cut
          megaVfParts.push(
            `colorchannelmixer=rr=${(1 + 0.04 * s).toFixed(4)}:gg=${(1 + 0.02 * s).toFixed(4)}:bb=${(1 - 0.03 * s).toFixed(4)}`
          );
          break;
        case "cool":
          // Cool tint — slight blue boost, slight red cut
          megaVfParts.push(
            `colorchannelmixer=rr=${(1 - 0.03 * s).toFixed(4)}:gg=${(1 + 0.01 * s).toFixed(4)}:bb=${(1 + 0.04 * s).toFixed(4)}`
          );
          break;
        case "vintage":
          // Vintage — slight desaturation via cross-channel bleed + warm shadow
          megaVfParts.push(
            `colorchannelmixer=rr=${(1 - 0.02 * s).toFixed(4)}:rg=${(0.02 * s).toFixed(4)}:gg=${(1 - 0.01 * s).toFixed(4)}:bb=${(1 - 0.03 * s).toFixed(4)}:br=${(0.01 * s).toFixed(4)}`
          );
          break;
      }
    }

    // Evolved flash — brief brightness pulse at a random point in the video.
    // Not a frame insertion (which Instagram now detects) but a smooth 4-frame
    // brightness/contrast spike that creates a pattern interrupt → viewer rewatches
    // → higher retention → algorithm pushes harder. Also breaks temporal hash.
    if (config.evolvedFlash) {
      const flashTime = parseFloat(rand(0.8, Math.max(1.5, effectiveDuration - 1.0)).toFixed(3));
      const flashDur = 0.13; // ~4 frames at 30fps
      const flashBright = parseFloat(rand(0.12, 0.25).toFixed(3));
      const flashContrast = parseFloat(rand(1.08, 1.18).toFixed(3));
      megaVfParts.push(
        `eq=brightness=${flashBright}:contrast=${flashContrast}:enable='between(t,${flashTime},${(flashTime + flashDur).toFixed(3)})'`
      );
    }

    // Safety: scale to exact original dimensions — guarantees no black edges from
    // border pad, spatial shift, or resolution shift rounding issues.
    // Using lanczos for quality, then hard crop to exact size, then setsar to clean SAR.
    megaVfParts.push(`scale=${origW}:${origH}:flags=lanczos`);

    // Final format conversion
    megaVfParts.push("format=yuv420p", "setsar=1");

    // --- Build audio filter chain ---
    // Audio noise floor needs amix via filter_complex (two inputs).
    // Duration pad needs adelay/apad. Both merged here.
    // Skip all audio processing if the input has no audio stream.
    const needsNoise = config.audioNoiseFloor && concatHasAudio;
    const needsDurationPadAudio = config.durationPad && concatHasAudio;

    // Noise has to last at least as long as the voice or the mix closes early.
    const noiseDur = Math.max(voiceEnd + (startPadMs + endPadMs) / 1000, 0.1);

    // Build the filter_complex string
    const megaVfChain = megaVfParts.join(",");
    let fcParts: string[] = [];
    let mapArgs: string;
    let audioEncodeArgs: string;
    let inputArgs = `ffmpeg -y -i "${outputPath}"`;

    if (needsNoise) {
      // Two inputs: video file + noise source
      inputArgs += ` -f lavfi -t ${noiseDur.toFixed(3)} -i "anoisesrc=d=${noiseDur.toFixed(3)}:c=pink:a=0.004"`;

      // Video chain
      fcParts.push(`[0:v]${megaVfChain}[vout]`);

      // Pad the voice BEFORE the mix. Padding afterwards only adds silence past a cut word.
      fcParts.push(protectedVoiceChain({ voiceEnd, startPadMs, endPadMs, noise: true }));

      mapArgs = `-map "[vout]" -map "[aout]"`;
      audioEncodeArgs = `-c:a aac -b:a ${audioBitrate}k`;
    } else if (needsDurationPadAudio) {
      // Single input, but need filter_complex for consistent handling
      fcParts.push(`[0:v]${megaVfChain}[vout]`);
      fcParts.push(protectedVoiceChain({ voiceEnd, startPadMs, endPadMs, noise: false }));
      mapArgs = `-map "[vout]" -map "[aout]"`;
      audioEncodeArgs = `-c:a aac -b:a ${audioBitrate}k`;
    } else {
      // No audio processing needed — use simple -vf (faster than filter_complex)
      fcParts = [];
      mapArgs = concatHasAudio ? `-map 0:v:0 -map 0:a:0` : `-map 0:v:0`;
      audioEncodeArgs = concatHasAudio ? "-c:a copy" : "-an";
    }

    const megaPath = path.join(tmpDir, "output_mega.mp4");

    if (fcParts.length > 0) {
      await execAsync(
        `${inputArgs} -filter_complex "${fcParts.join(";")}" ${mapArgs} ` +
          `${h264EncodeArgs({ crf: crfValue, preset: "fast", fps: 30 })} -colorspace bt709 -color_trc bt709 -color_primaries bt709 -threads 8 ${audioEncodeArgs} ` +
          `-f mp4 -brand isom -movflags +faststart "${megaPath}"`,
        EXEC_OPTIONS
      );
    } else {
      await execAsync(
        `${inputArgs} ${mapArgs} -vf "${megaVfChain}" ` +
          `${h264EncodeArgs({ crf: crfValue, preset: "fast", fps: 30 })} -colorspace bt709 -color_trc bt709 -color_primaries bt709 -threads 8 ${audioEncodeArgs} ` +
          `-f mp4 -brand isom -movflags +faststart "${megaPath}"`,
        EXEC_OPTIONS
      );
    }
    let finalOutputPath = megaPath;

    // Picture flash stays separate (uses filter_complex with concat)
    updateProcessJob(jobId, { progress: 80, stage: "Adding effects" });
    if (picturePaths.length > 0) {
      const flashed = path.join(tmpDir, "output_flash.mp4");
      const mirrorRandom = true; // randomly mirror some flash images per copy
      const frames = await insertPictureFrames(finalOutputPath, picturePaths, flashed, crfValue, mirrorRandom);
      finalOutputPath = flashed;
      console.info(`[process] picture flash frames ${frames.join(", ")}`);
    }

    // Keyframe zoom stays separate (uses filter_complex with zoompan)
    if (config.keyframeZoom) {
      const zoomed = path.join(tmpDir, "output_zoom.mp4");
      const applied = await applyPunchZooms(finalOutputPath, zoomed, crfValue);
      if (applied) finalOutputPath = zoomed;
    }

    // Split animated zoom reframe — 3 sections with alternating zoom directions
    // This is the primary SSCD copy detection bypass: drops similarity from 0.99 to ~0.80
    if (config.reframeZoom !== false) {
      updateProcessJob(jobId, { progress: 85, stage: "Applying reframe" });
      const reframed = path.join(tmpDir, "output_reframe.mp4");
      const applied = await applySplitZoom(finalOutputPath, reframed, crfValue);
      if (applied) finalOutputPath = reframed;
    }

    updateProcessJob(jobId, { progress: 90, stage: "Finalising" });
    // === Strip stream-level encoder tags ===
    // ffmpeg embeds "Lavc... libx264" in the video stream encoder tag which is
    // a dead giveaway of automated processing. Strip it and re-inject clean metadata.
    const cleanedPath = path.join(tmpDir, "output_clean.mp4");
    const { args: finalMetaArgs, brand: finalBrand } = getMetadataArgs(config.metadata);
    const finalMetaStr = finalMetaArgs.map((arg) => {
      if (arg.includes("=") && arg.includes(" ")) {
        const eqIdx = arg.indexOf("=");
        return `${arg.substring(0, eqIdx)}="${arg.substring(eqIdx + 1)}"`;
      }
      if (!arg.startsWith("-") && arg.includes(" ")) return `"${arg}"`;
      return arg;
    }).join(" ");
    await execAsync(
      `ffmpeg -y -i "${finalOutputPath}" -c copy -map_metadata -1 ` +
        `-metadata:s:v handler_name="VideoHandler" ` +
        `-metadata:s:a handler_name="SoundHandler" ` +
        `${finalMetaStr} -brand ${finalBrand} -movflags +faststart "${cleanedPath}"`,
      EXEC_OPTIONS
    );
    const outputDur = await probeAV(cleanedPath);
    console.info(`[process] ${jobId} output video=${outputDur.video.toFixed(3)}s audio=${outputDur.audio.toFixed(3)}s`);

    updateProcessJob(jobId, { status: "done", progress: 100, outputPath: cleanedPath, filename: `uniq_${Date.now()}.mp4` });
    const finishedDir = tmpDir;
    setTimeout(() => {
      if (finishedDir) rm(finishedDir, { recursive: true, force: true }).catch(() => {});
    }, 2 * 60 * 60 * 1000);

    // Log processing job + history
    try {
      const origName = origFileName;
      await Promise.all([
        prisma.processingJob.create({
          data: { userId, fileName: origName, copies: 1, status: "completed" },
        }),
        prisma.processingHistory.create({
          data: {
            userId,
            sourceHash,
            fileName: origName,
            startTrim,
            zoomPct,
            cutPoints: JSON.stringify(uniqueCuts),
            mirror: config.mirror,
            grainEnabled: config.grain,
            grainIntensity: config.grainIntensity,
            sharpenEnabled: config.sharpen,
            sharpenAmount: config.sharpenAmount,
            metadataProfile: typeof config.metadata === "string" ? config.metadata : config.metadata[0],
            speedFactor,
            brightnessDelta,
            contrastDelta,
            saturationDelta,
            crfValue,
            gopSize,
            hueRotation,
            gammaShift,
            cropOffsetX,
            cropOffsetY,
            introFadeDuration,
          },
        }),
      ]);
    } catch {}

  } catch (error: unknown) {
    if (tmpDir) rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    if (chargedUserId && creditSource) {
      await refundCredits(chargedUserId, 1, creditSource).catch((refundError) => {
        console.error("Credit refund failed:", refundError);
      });
    }
    const message = error instanceof Error ? error.message : "Unknown error";
    updateProcessJob(jobId, { status: "failed", error: message, progress: 0 });
    console.error("Processing error:", error);
  }
  })();

    return NextResponse.json({ jobId, ...(generatedUploadId ? { uploadId: generatedUploadId } : {}) });
  } catch (error: unknown) {
    if (tmpDir) rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    if (chargedUserId && creditSource) {
      await refundCredits(chargedUserId, 1, creditSource).catch((refundError) => {
        console.error("Credit refund failed:", refundError);
      });
    }
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Processing error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
