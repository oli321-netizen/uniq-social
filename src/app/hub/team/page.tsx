"use client";

import { useEffect, useState } from "react";
import { InviteDialog } from "@/components/hub/InviteMembers";

type Member = { id: string; email: string; teamRole: string | null; credits: number };
type TeamInfo = {
  id: string;
  name: string;
  credits: number;
  members: Member[];
  invites: { id: string; email: string }[];
};

export default function TeamPage() {
  const [role, setRole] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [team, setTeam] = useState<TeamInfo | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  async function load() {
    const res = await fetch("/api/team");
    const data = await res.json().catch(() => ({}));
    setTeam(data.team || null);
    setRole(data.role || null);
    setLoaded(true);
  }

  useEffect(() => {
    load().catch(() => setError("Could not load the team."));
  }, []);

  async function createTeam() {
    setError("");
    const res = await fetch("/api/team", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "create", name: name.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || "Could not create the team.");
      return;
    }
    setName("");
    await load();
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-3 py-4 sm:px-4">
      <h1 className="text-[15px] font-medium">Team</h1>
      {!loaded && <p className="text-[12px] text-[#8a8ea3]">Loading</p>}
      {loaded && !team && (
        <div className="rounded-[10px] border border-[#1e2130] bg-[#10121c] p-3">
          <label className="text-[12px] text-[#8a8ea3]" htmlFor="team-name">Team name</label>
          <div className="mt-1 flex gap-2">
            <input id="team-name" value={name} onChange={(event) => setName(event.target.value)} className="min-w-0 flex-1 rounded-[7px] border border-[#262a3c] bg-[#0d0f19] px-3 py-2 text-[13px] outline-none" />
            <button type="button" onClick={createTeam} className="rounded-[7px] bg-[#7c5cff] px-3 py-2 text-[13px] text-white">Create</button>
          </div>
        </div>
      )}
      {team && (
        <div className="rounded-[10px] border border-[#1e2130] bg-[#10121c] p-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[13px]">{team.name}</p>
              <p className="text-[12px] text-[#8a8ea3]">{role === "owner" ? "Owner" : "Member"} · {team.members.length} member{team.members.length === 1 ? "" : "s"}</p>
            </div>
            <p className="text-[12px] text-[#8a8ea3]">{team.credits} pool credits</p>
          </div>
          {role === "owner" && (
            <button type="button" onClick={() => setOpen(true)} className="mt-3 rounded-[7px] bg-[#7c5cff] px-3 py-2 text-[13px] text-white">
              Invite members
            </button>
          )}
          <div className="mt-3 border-t border-[#1e2130] pt-2">
            {team.members.map((member) => (
              <div key={member.id} className="flex items-center justify-between gap-2 py-1.5 text-[13px]">
                <span className="min-w-0 truncate">{member.email}</span>
                <span className="shrink-0 text-[12px] text-[#8a8ea3]">{member.teamRole === "owner" ? "Owner" : "Member"}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      {error && <p className="text-[12px] text-red-300">{error}</p>}
      {open && <InviteDialog onClose={() => { setOpen(false); load().catch(() => {}); }} />}
    </div>
  );
}
