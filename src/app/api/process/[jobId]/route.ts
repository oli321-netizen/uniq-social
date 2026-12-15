import { NextRequest, NextResponse } from "next/server";
import { canReadProcessJob, requestUserId } from "@/lib/process-access";
import { getProcessJob } from "@/lib/process-jobs";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: { jobId: string } }) {
  const userId = await requestUserId(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const job = getProcessJob(params.jobId);
  if (!job) return NextResponse.json({ error: "Job not found" }, { status: 404 });
  if (!(await canReadProcessJob(userId, job.userId))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return NextResponse.json({
    jobId: job.id,
    status: job.status,
    progress: job.progress,
    stage: job.stage,
    error: job.error,
    resultUrl: job.status === "done" ? `/api/process/${job.id}/file` : "",
    filename: job.filename,
  });
}
