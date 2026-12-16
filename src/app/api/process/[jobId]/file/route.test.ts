import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { serveProcessFile } from "@/lib/process-file";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main() {
  const missing = serveProcessFile("/tmp/uniq-missing-download.mp4", "clip.mp4", true, null);
  assert(missing.status === 404, `missing status ${missing.status}`);
  const missingBody = await missing.json();
  assert(missingBody.error === "File expired or not found", missingBody.error);

  const dir = mkdtempSync(join(tmpdir(), "dl-"));
  const file = join(dir, "clip.mp4");
  const bytes = Buffer.from("video-bytes-for-safari-download-check");
  writeFileSync(file, bytes);

  const ranged = serveProcessFile(file, "clip.mp4", true, "bytes=0-3");
  assert(ranged.status === 200, `download status ${ranged.status}`);
  assert(ranged.headers.get("cache-control") === "no-store", "download is not cached");
  assert((ranged.headers.get("content-disposition") || "").includes('filename="clip.mp4"'), "attachment name");
  assert(ranged.headers.get("content-length") === String(bytes.length), "full length, not the range");
  const body = Buffer.from(await ranged.arrayBuffer());
  assert(body.equals(bytes), "download body is the whole file");

  const preview = serveProcessFile(file, "clip.mp4", false, "bytes=0-3");
  assert(preview.status === 206, `preview status ${preview.status}`);
  assert(preview.headers.get("content-length") === "4", "preview honors the range");
  assert(preview.headers.get("cache-control") !== "no-store", "preview can be cached for the player");

  rmSync(dir, { recursive: true, force: true });
  console.log("file download ok");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
