"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { signIn } from "next-auth/react";
import { Fingerprint, Loader2, Users, Zap, Check } from "lucide-react";
import { signInFailureMessage, signupFollowUp } from "@/lib/invite-signup";

type InviteDetails = {
  id: string;
  email: string;
  teamName: string;
  memberCount: number;
  credits: number;
};

export default function InvitePage() {
  const params = useParams();
  const router = useRouter();
  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"create" | "sign-in">("create");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    async function fetchInvite() {
      try {
        const res = await fetch(`/api/team/invite-details?id=${params.id}`);
        const data = await res.json();
        if (!res.ok) {
          setError(data.error || "Invite not found");
        } else {
          setInvite(data);
        }
      } catch {
        setError("Failed to load invite");
      }
      setLoading(false);
    }
    if (params.id) fetchInvite();
  }, [params.id]);

  async function signInAndJoin(address: string, secret: string) {
    const signed = await signIn("credentials", { email: address, password: secret, redirect: false });
    const message = signInFailureMessage(signed?.error);
    if (message) {
      setFormError(message);
      setBusy(false);
      return;
    }
    const accept = await fetch("/api/team", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "accept", inviteId: invite?.id }),
    });
    const body = await accept.json().catch(() => ({}));
    if (!accept.ok) {
      setFormError(body.error || "Signed in, but the invite could not be accepted.");
      setBusy(false);
      return;
    }
    router.push("/dashboard");
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!invite) return;
    setFormError("");
    setBusy(true);
    try {
      if (mode === "sign-in") {
        await signInAndJoin(invite.email, password);
        return;
      }
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email: invite.email, password, inviteId: invite.id }),
      });
      const data = await res.json().catch(() => ({}));
      const step = signupFollowUp(data);
      if (step === "switch-to-sign-in") {
        setMode("sign-in");
        setFormError(data.error || "This email already has an account. Sign in to join the team.");
        setBusy(false);
        return;
      }
      if (step !== "sign-in") {
        setFormError(data.error || "Could not create the account.");
        setBusy(false);
        return;
      }
      const signed = await signIn("credentials", { email: invite.email, password, redirect: false });
      const message = signInFailureMessage(signed?.error);
      if (message) {
        setFormError(message);
        setBusy(false);
        return;
      }
      router.push("/dashboard");
    } catch {
      setFormError("Something went wrong. Try again.");
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0a0b14] flex items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-purple-400" />
      </div>
    );
  }

  if (error || !invite) {
    return (
      <div className="min-h-screen bg-[#0a0b14] flex items-center justify-center px-4">
        <div className="fixed inset-0 grid-bg opacity-30 pointer-events-none" />
        <div className="w-full max-w-md relative z-10 text-center">
          <div className="rounded-2xl border border-white/5 bg-white/[0.02] backdrop-blur-sm p-8">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-red-500/10 border border-red-500/20">
              <Users className="h-7 w-7 text-red-400" />
            </div>
            <h1 className="text-xl font-bold text-white mb-2">Invite Unavailable</h1>
            <p className="text-sm text-slate-500 mb-6">{error || "This invite is no longer valid."}</p>
            <a
              href="/login"
              className="inline-block rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-semibold py-3 px-8 text-sm transition-colors"
            >
              Go to Login
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0a0b14] flex items-center justify-center px-4">
      <div className="fixed inset-0 grid-bg opacity-30 pointer-events-none" />

      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-8">
          <a href="/" className="inline-flex items-center gap-2 mb-6">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-500/10 border border-purple-500/20">
              <Fingerprint className="h-5 w-5 text-purple-400" />
            </div>
            <span className="text-xl font-bold tracking-tight">
              Uniq<span className="text-purple-400">Social</span>
            </span>
          </a>
          <h1 className="text-2xl font-bold mb-2">You&apos;ve been invited!</h1>
          <p className="text-sm text-slate-500">
            Join <span className="text-white font-medium">{invite.teamName}</span> on UniqSocial
          </p>
        </div>

        <div className="rounded-2xl border border-white/5 bg-white/[0.02] backdrop-blur-sm p-8">
          {/* Team info */}
          <div className="space-y-4 mb-8">
            <div className="flex items-center gap-3 p-4 rounded-xl bg-white/[0.03] border border-white/5">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-purple-500/10 border border-purple-500/20">
                <Users className="h-5 w-5 text-purple-400" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">{invite.teamName}</p>
                <p className="text-xs text-slate-500">{invite.memberCount} member{invite.memberCount !== 1 ? "s" : ""}</p>
              </div>
            </div>

            {invite.credits > 0 && (
              <div className="flex items-center gap-3 p-4 rounded-xl bg-white/[0.03] border border-white/5">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-green-500/10 border border-green-500/20">
                  <Zap className="h-5 w-5 text-green-400" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-white">{invite.credits} credits</p>
                  <p className="text-xs text-slate-500">Assigned to you by the team owner</p>
                </div>
              </div>
            )}

            <div className="flex items-center gap-3 p-4 rounded-xl bg-white/[0.03] border border-white/5">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-500/10 border border-blue-500/20">
                <Check className="h-5 w-5 text-blue-400" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">Team account</p>
                <p className="text-xs text-slate-500">You&apos;ll use the team&apos;s shared credit pool</p>
              </div>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            {formError && (
              <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-300">{formError}</p>
            )}
            {mode === "create" && (
              <label className="block text-xs text-slate-500">
                Name
                <input
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  autoComplete="name"
                  className="mt-1 w-full rounded-xl border border-white/10 bg-white/5 px-3 py-3 text-sm text-white outline-none"
                />
              </label>
            )}
            <label className="block text-xs text-slate-500">
              Email
              <input
                type="email"
                readOnly
                value={invite.email}
                aria-label="Email"
                className="mt-1 w-full rounded-xl border border-white/10 bg-white/5 px-3 py-3 text-sm text-slate-300 outline-none"
              />
            </label>
            <label className="block text-xs text-slate-500">
              Password
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={mode === "create" ? "new-password" : "current-password"}
                placeholder={mode === "create" ? "At least 6 characters" : "Your password"}
                className="mt-1 w-full rounded-xl border border-white/10 bg-white/5 px-3 py-3 text-sm text-white outline-none placeholder:text-slate-600"
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-xl font-medium text-sm bg-purple-600 hover:bg-purple-700 text-white transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : mode === "create" ? "Create account and join" : "Sign in and join"}
            </button>
          </form>

          <div className="mt-4 flex items-center justify-between text-xs">
            <button type="button" className="text-slate-500 hover:text-purple-400" onClick={() => { setMode(mode === "create" ? "sign-in" : "create"); setFormError(""); }}>
              {mode === "create" ? "Already have an account? Sign in" : "Need an account? Sign up"}
            </button>
            <a href={`/forgot-password?email=${encodeURIComponent(invite.email)}`} className="text-slate-500 hover:text-purple-400">Forgot password?</a>
          </div>
        </div>
      </div>
    </div>
  );
}
