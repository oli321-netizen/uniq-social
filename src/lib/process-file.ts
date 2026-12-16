import { createReadStream, existsSync, statSync } from "fs";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import { fileResponse } from "@/lib/file-response";

function safeFilename(name: string) {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned || "video.mp4";
}

export function serveProcessFile(outputPath: string, filename: string, download: boolean, range: string | null) {
  if (!existsSync(outputPath)) {
    return NextResponse.json({ error: "File expired or not found" }, { status: 404 });
  }
  if (download) {
    const size = statSync(outputPath).size;
    const headers = new Headers({
      "Content-Type": "video/mp4",
      "Content-Disposition": `attachment; filename="${safeFilename(filename)}"`,
      "Content-Length": String(size),
      "Cache-Control": "no-store",
    });
    return new NextResponse(Readable.toWeb(createReadStream(outputPath)) as ReadableStream, { status: 200, headers });
  }
  const headers = new Headers();
  if (range) headers.set("range", range);
  return fileResponse(outputPath, new Request("http://localhost/file", { headers }), "video/mp4");
}
