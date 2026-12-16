import { existsSync, statSync } from "fs";
import { NextRequest, NextResponse } from "next/server";
import { canReadProcessJob, requestUserId } from "@/lib/process-access";
import { getProcessJob } from "@/lib/process-jobs";
import { serveProcessFile } from "@/lib/process-file";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: { jobId: string } }) {
  const userId = await requestUserId(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const job = getProcessJob(params.jobId);
  if (!job || job.status !== "done" || !job.outputPath || !existsSync(job.outputPath)) {
    return NextResponse.json({ error: "File expired or not found" }, { status: 404 });
  }
  if (!(await canReadProcessJob(userId, job.userId))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const download = req.nextUrl.searchParams.get("download") === "1";
  if (download) console.info(`[download] ${params.jobId} size=${statSync(job.outputPath).size}`);
  return serveProcessFile(job.outputPath, job.filename, download, req.headers.get("range"));
}
