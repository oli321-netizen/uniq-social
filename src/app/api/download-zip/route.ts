import { NextRequest } from "next/server";
import { requestUserId } from "@/lib/process-access";
import { downloadZipResponse, jobIdsFromParam } from "@/lib/download-zip";

export const dynamic = "force-dynamic";

async function idsFromBody(req: NextRequest): Promise<string[] | Response> {
  let body: { jobIds?: unknown; urls?: { url?: string }[] };
  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
      status: 400,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  if (Array.isArray(body.jobIds)) {
    return body.jobIds.filter((id): id is string => typeof id === "string");
  }
  const ids: string[] = [];
  for (const entry of body.urls || []) {
    const match = String(entry?.url || "").match(/\/api\/process\/([^/]+)\/file/);
    if (match) ids.push(decodeURIComponent(match[1]));
  }
  return ids;
}

export async function GET(req: NextRequest) {
  const userId = await requestUserId(req);
  return downloadZipResponse(userId, jobIdsFromParam(req.nextUrl.searchParams.get("jobs")));
}

export async function POST(req: NextRequest) {
  const userId = await requestUserId(req);
  const ids = await idsFromBody(req);
  if (ids instanceof Response) return ids;
  return downloadZipResponse(userId, ids);
}
