"use client";

import { useEffect, useState } from "react";

type Invite = { id: string; email: string };
type TeamInfo = {
  id: string;
  name: string;
  credits: number;
  members: { id: string; email: string; teamRole: string | null }[];
  invites: Invite[];
};

export function useTeamRole() {
  const [role, setRole] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/team")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) setRole(data?.role || null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return { role, loaded };
}

export function InviteMembersButton({ label, className }: { label: string; className?: string }) {
  const { role } = useTeamRole();
  const [open, setOpen] = useState(false);
  if (role !== "owner") return null;
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        {label}
      </button>
      {open && <InviteDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function InviteDialog({ onClose }: { onClose: () => void }) {
  const [emails, setEmails] = useState("");
  const [invites, setInvites] = useState<Invite[]>([]);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState("");

  async function load() {
    const res = await fetch("/api/team");
    const data = await res.json().catch(() => ({}));
    const team = data.team as TeamInfo | null;
    setInvites(team?.invites || []);
  }

  useEffect(() => {
    load().catch(() => setError("Could not load invites."));
  }, []);

  async function send() {
    const list = emails
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item, index, all) => item.includes("@") && all.indexOf(item) === index);
    if (!list.length) {
      setError("Enter at least one email.");
      return;
    }
    setBusy(true);
    setError("");
    setNote("");
    const failed: string[] = [];
    for (const email of list) {
      const res = await fetch("/api/team", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "invite", email, credits: 0 }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        failed.push(`${email}: ${data.error || "Could not send"}`);
      }
    }
    setBusy(false);
    setEmails("");
    if (failed.length) setError(failed.join(" "));
    else setNote(list.length === 1 ? "Invite sent." : `${list.length} invites sent.`);
    await load().catch(() => {});
  }

  async function copyLink(id: string) {
    const link = `${window.location.origin}/invite/${id}`;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(id);
    } catch {
      setError("Could not copy that link.");
    }
  }

  async function resend(id: string) {
    setError("");
    const res = await fetch("/api/team", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resend", inviteId: id }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "Could not resend.");
      return;
    }
    setNote("Invite resent.");
  }

  async function cancel(id: string) {
    setError("");
    const res = await fetch("/api/team", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel-invite", inviteId: id }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error || "Could not cancel.");
      return;
    }
    await load().catch(() => {});
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-3 sm:items-center">
      <button type="button" aria-label="Close invite" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-labelledby="invite-title" className="relative w-full max-w-md rounded-[10px] border border-[#1e2130] bg-[#10121c] p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="invite-title" className="text-[14px] font-medium">Invite members</h2>
          <button type="button" onClick={onClose} className="text-[12px] text-[#8a8ea3]">Close</button>
        </div>
        <label className="block text-[12px] text-[#8a8ea3]" htmlFor="invite-emails">Emails</label>
        <textarea
          id="invite-emails"
          value={emails}
          onChange={(event) => setEmails(event.target.value)}
          placeholder="one@example.com, two@example.com"
          rows={3}
          className="mt-1 w-full resize-none rounded-[7px] border border-[#262a3c] bg-[#0d0f19] px-3 py-2 text-[13px] outline-none"
        />
        <button type="button" disabled={busy} onClick={send} className="mt-3 w-full rounded-[7px] bg-[#7c5cff] py-2 text-[13px] text-white disabled:opacity-40">
          {busy ? "Sending" : "Send invite"}
        </button>
        {error && <p className="mt-2 text-[12px] text-red-300">{error}</p>}
        {note && <p className="mt-2 text-[12px] text-[#8a8ea3]">{note}</p>}
        <div className="mt-4 border-t border-[#1e2130] pt-3">
          <p className="mb-2 text-[12px] text-[#8a8ea3]">Pending</p>
          {invites.length === 0 && <p className="text-[12px] text-[#8a8ea3]">None yet.</p>}
          {invites.map((invite) => (
            <div key={invite.id} className="flex items-center justify-between gap-2 border-t border-[#191c2a] py-2 first:border-t-0">
              <span className="min-w-0 truncate text-[13px]">{invite.email}</span>
              <span className="flex shrink-0 gap-2 text-[12px]">
                <button type="button" className="text-[#c9bcff]" onClick={() => copyLink(invite.id)}>{copied === invite.id ? "Copied" : "Copy link"}</button>
                <button type="button" className="text-[#8a8ea3]" onClick={() => resend(invite.id)}>Resend</button>
                <button type="button" className="text-[#8a8ea3]" onClick={() => cancel(invite.id)}>Cancel</button>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
