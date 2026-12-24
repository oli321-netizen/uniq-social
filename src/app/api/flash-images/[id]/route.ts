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

// GET — serve the image binary
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getUserId(req);
  if (!userId) return new NextResponse("Unauthorized", { status: 401 });

  const { id } = await params;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { teamId: true } });

  const image = await prisma.flashImage.findFirst({
    where: user?.teamId
      ? { id, OR: [{ userId }, { teamId: user.teamId }] }
      : { id, userId },
  });

  if (!image) return new NextResponse("Not found", { status: 404 });

  const uint8 = new Uint8Array(image.data);
  return new NextResponse(uint8, {
    headers: {
      "Content-Type": image.mimeType,
      "Cache-Control": "private, max-age=86400",
    },
  });
}
