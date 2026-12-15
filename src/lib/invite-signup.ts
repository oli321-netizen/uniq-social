export function emailsMatch(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/** A stored password that bcrypt cannot check. Empty and non-hashes count as unset. */
export function passwordIsUnset(hash: string | null | undefined): boolean {
  if (!hash || !hash.trim()) return true;
  return !/^\$2[aby]\$/.test(hash);
}

export type InviteJoinInput = {
  user: { password: string; teamId: string | null } | null;
  inviteTeamId: string;
  inviteEmail: string;
  submittedEmail: string;
};

export type InviteJoinPlan =
  | { ok: true; action: "create" | "set-password" }
  | { ok: false; error: string; accountExists?: boolean };

export function planInviteJoin(input: InviteJoinInput): InviteJoinPlan {
  if (!emailsMatch(input.inviteEmail, input.submittedEmail)) {
    return { ok: false, error: "Use the email this invite was sent to." };
  }
  if (!input.user) return { ok: true, action: "create" };
  if (input.user.teamId && input.user.teamId !== input.inviteTeamId) {
    return { ok: false, error: "This account is already on another team. Leave that team first." };
  }
  if (passwordIsUnset(input.user.password)) return { ok: true, action: "set-password" };
  const already = input.user.teamId === input.inviteTeamId;
  return {
    ok: false,
    accountExists: true,
    error: already
      ? "This email already has an account. Sign in to continue."
      : "This email already has an account. Sign in with your password to join the team.",
  };
}

export function signupFollowUp(body: { needsVerification?: boolean; joined?: boolean; accountExists?: boolean; error?: string }) {
  if (body.accountExists) return "switch-to-sign-in" as const;
  if (body.needsVerification) return "verify-email" as const;
  if (body.joined) return "sign-in" as const;
  return "show-error" as const;
}

export function signInFailureMessage(error: string | null | undefined): string {
  if (!error) return "";
  return "That email and password don't match. Try again, or reset the password.";
}

export function passwordForRecoveredSignup(passwordHash: string | null | undefined, randomHash: string): string {
  return passwordIsUnset(passwordHash) ? randomHash : (passwordHash as string);
}
