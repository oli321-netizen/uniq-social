import { NextRequest, NextResponse } from "next/server";
import { mkdir } from "fs/promises";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { createWriteStream } from "fs";
import path from "path";
import { randomUUID } from "crypto";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/** Stream a Web API File/Blob to disk without buffering in memory */
async function streamToDisk(file: { stream: () => ReadableStream<Uint8Array> }, dest: string): Promise<void> {
  const webStream = file.stream();
  const nodeReadable = Readable.fromWeb(webStream as Parameters<typeof Readable.fromWeb>[0]);
  const ws = createWriteStream(dest);
  await pipeline(nodeReadable, ws);
}

type UploadPart = { name: string; size: number; type: string; stream: () => ReadableStream<Uint8Array> };

function asUpload(v: FormDataEntryValue | null): UploadPart | null {
  if (!v || typeof v === "string") return null;
  return v as unknown as UploadPart;
}

// Auto-cleanup upload dirs after 30 minutes
const UPLOAD_TTL_MS = 30 * 60 * 1000;
const uploadCleanupTimers = new Map<string, NodeJS.Timeout>();

function scheduleUploadCleanup(uploadId: string, dir: string) {
  const timer = setTimeout(async () => {
    uploadCleanupTimers.delete(uploadId);
    const { rm } = await import("fs/promises");
    rm(dir, { recursive: true, force: true }).catch(() => {});
  }, UPLOAD_TTL_MS);
  uploadCleanupTimers.set(uploadId, timer);
}

export async function POST(req: NextRequest) {
  try {
    // Auth check
    let userId: string | undefined;
    const session = await getServerSession(authOptions);
    userId = (session?.user as { id?: string })?.id;
    if (!userId) {
      const token = await getToken({ req });
      userId = token?.sub;
    }
    if (!userId) {
      // API key auth
      const authHeader = req.headers.get("authorization");
      if (authHeader?.startsWith("Bearer us_")) {
        const apiKey = await prisma.apiKey.findUnique({
          where: { key: authHeader.slice(7) },
          select: { userId: true, id: true },
        });
        if (apiKey) userId = apiKey.userId;
      }
    }
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const formData = await req.formData();
    const file = asUpload(formData.get("video"));

    if (!file) {
      return NextResponse.json({ error: "No video file provided" }, { status: 400 });
    }

    const uploadId = randomUUID();
    const uploadDir = path.join("/tmp", "uniq-uploads", uploadId);
    await mkdir(uploadDir, { recursive: true });

    // Stream video to disk
    const inputPath = path.join(uploadDir, `input${path.extname(file.name)}`);
    await streamToDisk(file, inputPath);

    // Stream picture flash images to disk
    const pictureNames: string[] = [];
    const pictureUploads: UploadPart[] = [];
    const legacy = asUpload(formData.get("picture"));
    if (legacy && legacy.size > 0) pictureUploads.push(legacy);
    for (let pi = 0; pi < 10; pi++) {
      const pic = asUpload(formData.get(`picture${pi}`));
      if (pic && pic.size > 0) pictureUploads.push(pic);
    }

    for (let pi = 0; pi < pictureUploads.length; pi++) {
      const picture = pictureUploads[pi];
      if (picture.size > 25 * 1024 * 1024) {
        return NextResponse.json({ error: "Picture must be 25 MB or smaller." }, { status: 400 });
      }
      const mime = picture.type.toLowerCase();
      const mimeOk = mime === "image/jpeg" || mime === "image/png" || mime === "image/webp";
      const nameOk = /\.(jpe?g|png|webp)$/i.test(picture.name);
      if (!mimeOk || !nameOk) {
        return NextResponse.json({ error: "Picture must be a jpg, png, or webp." }, { status: 400 });
      }
      const ext = /\.png$/i.test(picture.name) ? ".png" : /\.webp$/i.test(picture.name) ? ".webp" : ".jpg";
      const pPath = path.join(uploadDir, `flash${pi}${ext}`);
      await streamToDisk(picture, pPath);
      pictureNames.push(`flash${pi}${ext}`);
    }

    // Schedule auto-cleanup
    scheduleUploadCleanup(uploadId, uploadDir);

    return NextResponse.json({ uploadId, pictures: pictureNames.length });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Upload error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
