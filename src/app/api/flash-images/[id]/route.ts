import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readFile } from "fs/promises";
import path from "path";

const GALLERY_DIR = "/data/flash-gallery";

async function getUserId(req: NextRequest): Promise<string | null> {
  const session = await getServerSession(authOptions);
  if ((session?.user as { id?: string })?.id) return (session!.user as { id: string }).id;
  const token = await getToken({ req });
  return (token?.sub as string) || null;
}

// GET — serve the image from disk
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId(req);
  if (!userId) return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await params;

  const image = await prisma.flashImage.findFirst({
    where: { id, userId },
    select: { id: true, mimeType: true, userId: true },
  });

  if (!image) return new NextResponse("Not found", { status: 404 });

  // Try reading from disk first (new storage), fall back to DB (legacy)
  const userDir = path.join(GALLERY_DIR, userId);
  for (const ext of [".jpg", ".png", ".webp"]) {
    try {
      const data = await readFile(path.join(userDir, `${id}${ext}`));
      return new NextResponse(data, {
        headers: {
          "Content-Type": image.mimeType,
          "Cache-Control": "private, max-age=86400",
        },
      });
    } catch { /* try next ext */ }
  }

  // Fallback: serve from DB (for images saved before this change)
  const full = await prisma.flashImage.findFirst({
    where: { id, userId },
  });
  if (!full || !full.data || full.data.length === 0) return new NextResponse("Not found", { status: 404 });

  const uint8 = new Uint8Array(full.data);
  return new NextResponse(uint8, {
    headers: {
      "Content-Type": full.mimeType,
      "Cache-Control": "private, max-age=86400",
    },
  });
}
