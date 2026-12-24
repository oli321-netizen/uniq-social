import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

async function getUserId(req: NextRequest): Promise<string | null> {
  const session = await getServerSession(authOptions);
  if ((session?.user as { id?: string })?.id) return (session!.user as { id: string }).id;
  const token = await getToken({ req });
  return (token?.sub as string) || null;
}

// GET — list flash images for user (and their team)
export async function GET(req: NextRequest) {
  const userId = await getUserId(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { teamId: true } });

  const images = await prisma.flashImage.findMany({
    where: user?.teamId
      ? { OR: [{ userId }, { teamId: user.teamId }] }
      : { userId },
    select: {
      id: true,
      name: true,
      mimeType: true,
      size: true,
      createdAt: true,
      userId: true,
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json({ images });
}

// POST — upload a flash image
export async function POST(req: NextRequest) {
  const userId = await getUserId(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const formData = await req.formData();
  const file = formData.get("image") as File | null;
  if (!file || file.size <= 0) {
    return NextResponse.json({ error: "No image provided" }, { status: 400 });
  }
  if (file.size > 25 * 1024 * 1024) {
    return NextResponse.json({ error: "Image must be 25 MB or smaller" }, { status: 400 });
  }
  const mime = file.type.toLowerCase();
  const mimeOk = mime === "image/jpeg" || mime === "image/png" || mime === "image/webp";
  const nameOk = /\.(jpe?g|png|webp)$/i.test(file.name);
  if (!mimeOk || !nameOk) {
    return NextResponse.json({ error: "Image must be a jpg, png, or webp" }, { status: 400 });
  }

  // Check limit: max 20 images per user
  const count = await prisma.flashImage.count({ where: { userId } });
  if (count >= 20) {
    return NextResponse.json({ error: "Maximum 20 images. Delete some to upload more." }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { teamId: true } });
  const buffer = Buffer.from(await file.arrayBuffer());

  const image = await prisma.flashImage.create({
    data: {
      userId,
      teamId: user?.teamId || null,
      name: file.name,
      mimeType: mime,
      data: buffer,
      size: file.size,
    },
    select: {
      id: true,
      name: true,
      mimeType: true,
      size: true,
      createdAt: true,
      userId: true,
    },
  });

  return NextResponse.json({ image });
}

// DELETE — remove a flash image
export async function DELETE(req: NextRequest) {
  const userId = await getUserId(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await req.json();
  if (!id) return NextResponse.json({ error: "Missing image id" }, { status: 400 });

  // Only allow deleting own images
  const image = await prisma.flashImage.findFirst({ where: { id, userId } });
  if (!image) return NextResponse.json({ error: "Image not found" }, { status: 404 });

  await prisma.flashImage.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
