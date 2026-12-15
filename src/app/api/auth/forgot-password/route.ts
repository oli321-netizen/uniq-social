import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limit";
import { randomUUID } from "crypto";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { sendPasswordResetEmail } from "@/lib/email";
import { emailsMatch, passwordForRecoveredSignup } from "@/lib/invite-signup";

export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for") || "unknown";
  const rl = rateLimit(`forgot:${ip}`, 3600000, 5);
  if (!rl.ok) return NextResponse.json({ error: "Too many attempts. Try again later." }, { status: 429 });
  try {
    const { email } = await req.json();

    if (!email) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 });
    }

    const normalised = email.toLowerCase().trim();
    let user = await prisma.user.findUnique({ where: { email: normalised } });

    // A signup that never finished has no user row, so a reset email would go nowhere.
    if (!user) {
      const pending = await prisma.emailVerification.findFirst({
        where: { email: normalised, userId: null },
        orderBy: { createdAt: "desc" },
      });
      if (!pending) return NextResponse.json({ success: true });
      const password = passwordForRecoveredSignup(pending.passwordHash, await bcrypt.hash(randomUUID(), 12));
      user = await prisma.user.create({
        data: { email: normalised, password, emailVerified: false, credits: 5, plan: "free" },
      });
      if (pending.inviteId) {
        const invite = await prisma.teamInvite.findFirst({ where: { id: pending.inviteId, status: "pending" } });
        if (invite && emailsMatch(invite.email, normalised)) {
          await prisma.user.update({
            where: { id: user.id },
            data: {
              teamId: invite.teamId,
              teamRole: "member",
              ...(invite.credits > 0 ? { credits: invite.credits } : {}),
            },
          });
          await prisma.teamInvite.update({ where: { id: invite.id }, data: { status: "accepted" } });
        }
      }
      await prisma.emailVerification.deleteMany({ where: { email: normalised, userId: null } });
    }

    // Invalidate any existing unused tokens for this user
    await prisma.passwordReset.updateMany({
      where: { userId: user.id, used: false },
      data: { used: true },
    });

    // Create a new reset token (expires in 1 hour)
    const token = randomUUID();
    await prisma.passwordReset.create({
      data: {
        token,
        userId: user.id,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
      },
    });

    // Send the reset email
    await sendPasswordResetEmail(normalised, token);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Forgot password error:", error);
    // Still return success to prevent enumeration
    return NextResponse.json({ success: true });
  }
}
