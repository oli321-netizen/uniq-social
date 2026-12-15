"use client";

import { useState, useEffect, Suspense } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";
import { Fingerprint, Loader2, Mail, Lock, ArrowRight } from "lucide-react";
import { signInFailureMessage, signupFollowUp } from "@/lib/invite-signup";

function LoginForm() {
  const [isSignUp, setIsSignUp] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");
  const [code, setCode] = useState("");
  const searchParams = useSearchParams();
  const router = useRouter();
  const inviteId = searchParams.get("invite") || "";

  useEffect(() => {
    if (searchParams.get("signup") === "true") setIsSignUp(true);
    const prefill = searchParams.get("email");
    if (prefill) setEmail(prefill);
    const urlError = searchParams.get("error");
    if (urlError) {
      setError(urlError === "CredentialsSignin" ? signInFailureMessage(urlError) : "Something went wrong. Please try again.");
    }
  }, [searchParams]);

  async function finishSignIn(address: string, secret: string) {
    const result = await signIn("credentials", { email: address, password: secret, redirect: false });
    const message = signInFailureMessage(result?.error);
    if (message) {
      setError(message);
      setLoading(false);
      return;
    }
    if (inviteId) {
      const accept = await fetch("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "accept", inviteId }),
      });
      const body = await accept.json().catch(() => ({}));
      if (!accept.ok) {
        setError(body.error || "Signed in, but the invite could not be accepted.");
        setLoading(false);
        return;
      }
    }
    const raw = searchParams.get("callbackUrl") || "";
    const safe = raw.startsWith("/") && !raw.startsWith("//") ? raw : "";
    router.push(!safe || safe === "/" || safe === "/hub" ? "/dashboard" : safe);
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      if (isSignUp) {
        const res = await fetch("/api/auth/signup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password, ...(inviteId ? { inviteId } : {}) }),
        });
        const data = await res.json().catch(() => ({}));
        const step = signupFollowUp(data);
        if (step === "verify-email") {
          setPendingEmail(data.email || email);
          setLoading(false);
          return;
        }
        if (step === "switch-to-sign-in") {
          setIsSignUp(false);
          setError(data.error || "This email already has an account. Sign in to continue.");
          setLoading(false);
          return;
        }
        if (step === "show-error" || !res.ok) {
          setError(data.error || "Signup failed");
          setLoading(false);
          return;
        }
      }
      await finishSignIn(email, password);
    } catch {
      setError("Something went wrong. Try again.");
      setLoading(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: pendingEmail, code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "That code didn't work.");
        setLoading(false);
        return;
      }
      await finishSignIn(pendingEmail, password);
    } catch {
      setError("Something went wrong. Try again.");
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0a0b14] flex items-center justify-center px-4">
      <div className="fixed inset-0 grid-bg opacity-30 pointer-events-none" />
      <div className="w-full max-w-md relative z-10">
        <div className="text-center mb-8">
          <a href="/" className="inline-flex items-center gap-2 mb-6">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-purple-500/10 border border-purple-500/20">
              <Fingerprint className="h-5 w-5 text-purple-400" />
            </div>
            <span className="text-[16px] font-semibold tracking-tight">uniq</span>
          </a>
          <h1 className="text-2xl font-bold mb-2">
            {isSignUp ? "Create your account" : "Welcome back"}
          </h1>
          <p className="text-sm text-slate-500">
            {isSignUp ? "Get 5 free credits when your email is verified" : "Sign in to continue"}
          </p>
        </div>

        <div className="rounded-2xl border border-white/5 bg-white/[0.02] backdrop-blur-sm p-8">
          {pendingEmail ? (
            <form onSubmit={handleVerify} className="space-y-5">
              {error && (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-sm text-red-400">{error}</div>
              )}
              <p className="text-sm text-slate-400">Enter the 6-digit code sent to <span className="text-white">{pendingEmail}</span>. Your account is created after the code is confirmed.</p>
              <input
                value={code}
                onChange={(event) => setCode(event.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                aria-label="Verification code"
                placeholder="6-digit code"
                className="w-full bg-white/5 border border-white/10 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-purple-500/50 placeholder:text-slate-700"
              />
              <button type="submit" disabled={loading} className="w-full py-3 rounded-[7px] font-medium text-[13px] bg-[#7c5cff] text-white disabled:opacity-50">
                {loading ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : "Confirm and sign in"}
              </button>
            </form>
          ) : null}
          <form onSubmit={handleSubmit} className={`space-y-5 ${pendingEmail ? "hidden" : ""}`}>
            {error && (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/20 text-sm text-red-400">
                {error}
              </div>
            )}

            <div>
              <label className="text-xs text-slate-500 block mb-2 font-medium">Email</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-600" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full bg-white/5 border border-white/10 rounded-xl pl-10 pr-4 py-3 text-sm focus:outline-none focus:border-purple-500/50 placeholder:text-slate-700 transition-colors"
                />
              </div>
            </div>

            <div>
              <label className="text-xs text-slate-500 block mb-2 font-medium">Password</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-600" />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isSignUp ? "At least 6 characters" : "Your password"}
                  className="w-full bg-white/5 border border-white/10 rounded-xl pl-10 pr-4 py-3 text-sm focus:outline-none focus:border-purple-500/50 placeholder:text-slate-700 transition-colors"
                />
              </div>
            </div>

            {!isSignUp && (
              <div className="flex justify-end -mt-1">
                <a href="/forgot-password" className="text-xs text-slate-500 hover:text-purple-400 transition-colors">
                  Forgot password?
                </a>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-[7px] font-medium text-[13px] bg-[#7c5cff] hover:bg-[#6d4ef0] text-white flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <>
                  {isSignUp ? "Create Account" : "Sign In"}
                  <ArrowRight className="h-4 w-4" />
                </>
              )}
            </button>
          </form>

          <div className="mt-6 text-center">
            <button
              onClick={() => { setIsSignUp(!isSignUp); setError(""); }}
              className="text-sm text-slate-500 hover:text-purple-400 transition-colors"
            >
              {isSignUp ? "Already have an account? Sign in" : "Don't have an account? Sign up"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-[#0a0b14] flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-purple-400" />
      </div>
    }>
      <LoginForm />
    </Suspense>
  );
}
