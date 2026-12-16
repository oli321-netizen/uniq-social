import { NextRequest, NextResponse } from "next/server";
import { canReadProcessJob, requestUserId } from "@/lib/process-access";
import { fileResponse } from "@/lib/file-response";
import { getProcessJob } from "@/lib/process-jobs";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: { jobId: string } }) {
  const userId = await requestUserId(req);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const job = getProcessJob(params.jobId);
  if (!job || job.status !== "done" || !job.outputPath) {
    return NextResponse.json({ error: "Result is not ready" }, { status: 404 });
  }
  if (!(await canReadProcessJob(userId, job.userId))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return fileResponse(job.outputPath, req, "video/mp4", job.filename);
}
