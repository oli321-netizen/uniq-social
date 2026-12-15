import { NextRequest } from "next/server";
import { getServerSession } from "next-auth";
import { getToken } from "next-auth/jwt";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function requestUserId(req: NextRequest): Promise<string | null> {
  const session = await getServerSession(authOptions);
  const sessionId = (session?.user as { id?: string } | undefined)?.id;
  if (sessionId) return sessionId;
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET || "uniq-social-dev-secret-change-in-prod" });
  if (token?.id) return token.id as string;
  const authHeader = req.headers.get("authorization");
  if (authHeader?.startsWith("Bearer us_")) {
    const apiKey = await prisma.apiKey.findUnique({
      where: { key: authHeader.slice(7) },
      select: { userId: true },
    });
    if (apiKey) return apiKey.userId;
  }
  return null;
}

export async function canReadProcessJob(userId: string, ownerId: string): Promise<boolean> {
  if (userId === ownerId) return true;
  const [viewer, owner] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { teamId: true } }),
    prisma.user.findUnique({ where: { id: ownerId }, select: { teamId: true } }),
  ]);
  return Boolean(viewer?.teamId && viewer.teamId === owner?.teamId);
}
