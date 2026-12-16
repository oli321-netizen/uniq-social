import { NextRequest, NextResponse } from "next/server";
import { requestUserId } from "@/lib/process-access";
import { canReadProcessJob } from "@/lib/process-access";
import { getProcessJob } from "@/lib/process-jobs";
import { execSync } from "child_process";
import { readFileSync, mkdirSync, copyFileSync } from "fs";
import { join } from "path";
import { randomUUID } from "crypto";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const userId = await requestUserId(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  // Accept either jobIds (read files directly from disk) or urls (legacy)
  const jobIds = body.jobIds as string[] | undefined;
  const urls = body.urls as { url: string; filename: string }[] | undefined;

  // Extract job IDs from URLs if jobIds not provided
  let jobs: { jobId: string; filename: string }[] = [];

  if (jobIds && Array.isArray(jobIds) && jobIds.length > 0) {
    jobs = jobIds.map(id => ({ jobId: id, filename: `uniq_${id.slice(0, 8)}.mp4` }));
  } else if (urls && Array.isArray(urls) && urls.length > 0) {
    // Parse job IDs from URLs like /api/process/{jobId}/file
    for (const entry of urls) {
      const match = entry.url.match(/\/api\/process\/([^/]+)\/file/);
      if (match) {
        jobs.push({ jobId: match[1], filename: entry.filename || "video.mp4" });
      }
    }
  }

  if (jobs.length === 0 || jobs.length > 20) {
    return NextResponse.json({ error: "Provide 1-20 files" }, { status: 400 });
  }

  const tmpDir = join("/tmp", "uniq-zip", randomUUID());
  mkdirSync(tmpDir, { recursive: true });
  const zipPath = join(tmpDir, "output.zip");

  try {
    const filePaths: string[] = [];

    for (const entry of jobs) {
      try {
        const job = getProcessJob(entry.jobId);
        if (!job || job.status !== "done" || !job.outputPath) {
          console.error(`[zip] Job ${entry.jobId} not found or not done`);
          continue;
        }
        if (!(await canReadProcessJob(userId, job.userId))) {
          console.error(`[zip] Unauthorized for job ${entry.jobId}`);
          continue;
        }

        const safeName = (entry.filename || job.filename || "video.mp4").replace(/[^a-zA-Z0-9._-]/g, "_");
        const destPath = join(tmpDir, safeName);
        copyFileSync(job.outputPath, destPath);
        filePaths.push(safeName);
      } catch (err) {
        console.error(`[zip] Error reading job ${entry.jobId}:`, err);
      }
    }

    if (filePaths.length === 0) {
      return NextResponse.json({ error: "No files available — videos may have expired. Process again." }, { status: 400 });
    }

    // Use system zip (no compression — videos are already compressed)
    execSync(`cd "${tmpDir}" && zip -0 output.zip ${filePaths.map(f => `"${f}"`).join(" ")}`, {
      timeout: 120000,
    });

    const zipBuffer = readFileSync(zipPath);

    // Clean up
    try { execSync(`rm -rf "${tmpDir}"`); } catch { /* best effort */ }

    return new NextResponse(zipBuffer, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="uniq_${Date.now()}.zip"`,
        "Content-Length": String(zipBuffer.length),
      },
    });
  } catch (err) {
    console.error("[zip] Failed to create zip:", err);
    try { execSync(`rm -rf "${tmpDir}"`); } catch { /* */ }
    return NextResponse.json({ error: "Failed to create zip" }, { status: 500 });
  }
}
