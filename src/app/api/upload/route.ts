import { NextRequest, NextResponse } from "next/server";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

type UploadPart = { name: string; size: number; type: string; arrayBuffer: () => Promise<ArrayBuffer> };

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

    // Validate pictures before writing anything
    const pictureUploads: UploadPart[] = [];
    const legacy = asUpload(formData.get("picture"));
    if (legacy && legacy.size > 0) pictureUploads.push(legacy);
    for (let pi = 0; pi < 10; pi++) {
      const pic = asUpload(formData.get(`picture${pi}`));
      if (pic && pic.size > 0) pictureUploads.push(pic);
    }

    for (const picture of pictureUploads) {
      if (picture.size > 25 * 1024 * 1024) {
        return NextResponse.json({ error: "Picture must be 25 MB or smaller." }, { status: 400 });
      }
      const mime = picture.type.toLowerCase();
      const mimeOk = mime === "image/jpeg" || mime === "image/png" || mime === "image/webp";
      const nameOk = /\.(jpe?g|png|webp)$/i.test(picture.name);
      if (!mimeOk || !nameOk) {
        return NextResponse.json({ error: "Picture must be a jpg, png, or webp." }, { status: 400 });
      }
    }

    const uploadId = randomUUID();
    const uploadDir = path.join("/tmp", "uniq-uploads", uploadId);
    await mkdir(uploadDir, { recursive: true });

    // Respond immediately with uploadId — files are already in memory from formData(),
    // write them to disk in the background. This beats Railway's 300s proxy timeout.
    const bgWrite = (async () => {
      try {
        // Write video
        const inputPath = path.join(uploadDir, `input${path.extname(file.name)}`);
        const videoBuf = Buffer.from(await file.arrayBuffer());
        await writeFile(inputPath, videoBuf);

        // Write pictures in parallel
        const picNames: string[] = [];
        await Promise.all(
          pictureUploads.map(async (picture, pi) => {
            const ext = /\.png$/i.test(picture.name) ? ".png" : /\.webp$/i.test(picture.name) ? ".webp" : ".jpg";
            const pPath = path.join(uploadDir, `flash${pi}${ext}`);
            const picBuf = Buffer.from(await picture.arrayBuffer());
            await writeFile(pPath, picBuf);
            picNames[pi] = `flash${pi}${ext}`;
          })
        );

        // Write a manifest so process route knows what's available
        const manifest = {
          video: `input${path.extname(file.name)}`,
          pictures: picNames.filter(Boolean),
          ready: true,
        };
        await writeFile(path.join(uploadDir, "manifest.json"), JSON.stringify(manifest));
      } catch (err) {
        console.error("Background upload write error:", err);
      } finally {
        scheduleUploadCleanup(uploadId, uploadDir);
      }
    })();

    // Don't await bgWrite — respond now
    void bgWrite;

    return NextResponse.json({ uploadId, pictures: pictureUploads.length });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("Upload error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
