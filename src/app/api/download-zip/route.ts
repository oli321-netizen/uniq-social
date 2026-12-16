import { NextRequest, NextResponse } from "next/server";
import { requestUserId } from "@/lib/process-access";
import { execSync } from "child_process";
import { writeFileSync, readFileSync, mkdirSync } from "fs";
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

  const urls = body.urls as { url: string; filename: string }[] | undefined;
  if (!urls || !Array.isArray(urls) || urls.length === 0 || urls.length > 20) {
    return NextResponse.json({ error: "Provide 1-20 file URLs", received: typeof urls, keys: Object.keys(body) }, { status: 400 });
  }

  const tmpDir = join("/tmp", "uniq-zip", randomUUID());
  mkdirSync(tmpDir, { recursive: true });
  const zipPath = join(tmpDir, "output.zip");

  try {
    // Fetch all files server-side
    const filePaths: string[] = [];
    for (const entry of urls) {
      try {
        const parsed = new URL(entry.url, req.nextUrl.origin);
        if (parsed.origin !== req.nextUrl.origin) continue;

        const res = await fetch(parsed.toString(), {
          headers: { cookie: req.headers.get("cookie") || "" },
        });
        if (!res.ok) {
          console.error(`[zip] Failed to fetch ${entry.url}: ${res.status}`);
          continue;
        }

        const buf = Buffer.from(await res.arrayBuffer());
        const safeName = (entry.filename || "video.mp4").replace(/[^a-zA-Z0-9._-]/g, "_");
        const filePath = join(tmpDir, safeName);
        writeFileSync(filePath, buf);
        filePaths.push(safeName);
      } catch (err) {
        console.error(`[zip] Error fetching ${entry.url}:`, err);
      }
    }

    if (filePaths.length === 0) {
      return NextResponse.json({ error: "No files could be fetched" }, { status: 400 });
    }

    // Use system zip (no compression for speed — videos are already compressed)
    execSync(`cd "${tmpDir}" && zip -0 output.zip ${filePaths.map(f => `"${f}"`).join(" ")}`, {
      timeout: 120000,
    });

    const zipBuffer = readFileSync(zipPath);

    // Clean up
    try {
      execSync(`rm -rf "${tmpDir}"`);
    } catch { /* best effort */ }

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
