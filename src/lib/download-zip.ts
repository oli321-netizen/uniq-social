import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { createReadStream, existsSync, linkSync, copyFileSync, mkdirSync, statSync } from "fs";
import { rm } from "fs/promises";
import { join } from "path";
import { Readable } from "stream";
import { canReadProcessJob } from "@/lib/process-access";
import { getProcessJob } from "@/lib/process-jobs";

const MAX_JOBS = 20;
const ZIP_TIMEOUT_MS = 180_000;

export function jobIdsFromParam(value: string | null): string[] {
  return (value || "").split(",").map((id) => id.trim()).filter(Boolean);
}

export function uniqueZipName(filename: string, used: Set<string>): string {
  const cleaned = filename.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "") || "video.mp4";
  const dot = cleaned.lastIndexOf(".");
  const base = dot > 0 ? cleaned.slice(0, dot) : cleaned;
  const ext = dot > 0 ? cleaned.slice(dot) : "";
  let name = cleaned;
  let n = 2;
  while (used.has(name)) {
    name = `${base}_${n}${ext}`;
    n += 1;
  }
  used.add(name);
  return name;
}

function json(status: number, error: string) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function stageFile(source: string, dest: string) {
  try {
    linkSync(source, dest);
  } catch {
    copyFileSync(source, dest);
  }
}

function runZip(dir: string, names: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("zip", ["-0", "output.zip", ...names], { cwd: dir });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("zip timed out"));
    }, ZIP_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`zip exited ${code}`));
    });
  });
}

export async function downloadZipResponse(userId: string | null, jobIds: string[]): Promise<Response> {
  if (!userId) return json(401, "Unauthorized");
  const ids: string[] = [];
  for (const raw of jobIds) {
    const id = raw.trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  if (ids.length === 0 || ids.length > MAX_JOBS || ids.some((id) => !/^[A-Za-z0-9_-]{1,80}$/.test(id))) {
    return json(400, "Provide 1-20 videos");
  }

  const entries: { source: string; name: string }[] = [];
  const used = new Set<string>();
  for (const id of ids) {
    const job = getProcessJob(id);
    if (!job) return json(410, "One or more videos are missing or have expired. Process them again.");
    if (!(await canReadProcessJob(userId, job.userId))) return json(401, "Unauthorized");
    if (job.status !== "done" || !job.outputPath || !existsSync(job.outputPath)) {
      return json(410, "One or more videos are missing or have expired. Process them again.");
    }
    entries.push({ source: job.outputPath, name: uniqueZipName(job.filename || "video.mp4", used) });
  }

  const tmpDir = join("/tmp", "uniq-zip", randomUUID());
  mkdirSync(tmpDir, { recursive: true });
  const cleanup = () => {
    rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    for (const entry of entries) stageFile(entry.source, join(tmpDir, entry.name));
    await runZip(tmpDir, entries.map((entry) => entry.name));
    const zipPath = join(tmpDir, "output.zip");
    const size = statSync(zipPath).size;
    const node = createReadStream(zipPath);
    let cleaned = false;
    const finish = () => {
      if (cleaned) return;
      cleaned = true;
      cleanup();
    };
    node.once("close", finish);
    node.once("error", () => {
      node.destroy();
      finish();
    });
    const headers = new Headers({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="uniq_${Date.now()}.zip"`,
      "Content-Length": String(size),
      "Cache-Control": "no-store",
    });
    return new Response(Readable.toWeb(node) as ReadableStream, { status: 200, headers });
  } catch (error) {
    console.error("[zip] Failed to create zip:", error);
    cleanup();
    return json(500, "Failed to create zip");
  }
}
