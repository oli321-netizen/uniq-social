import { spawnSync } from "child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { downloadZipResponse, jobIdsFromParam, uniqueZipName } from "@/lib/download-zip";
import { createProcessJob, updateProcessJob } from "@/lib/process-jobs";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function zipNames(bytes: Buffer): string[] {
  const dir = mkdtempSync(join(tmpdir(), "zip-list-"));
  const file = join(dir, "out.zip");
  writeFileSync(file, bytes);
  const listed = spawnSync("python3", ["-c", "import zipfile,sys; print('\\n'.join(zipfile.ZipFile(sys.argv[1]).namelist()))", file], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  if (listed.status !== 0) throw new Error(listed.stderr || "could not read zip");
  return listed.stdout.trim().split("\n").filter(Boolean);
}

async function main() {
  const used = new Set<string>();
  assert(uniqueZipName("clip.mp4", used) === "clip.mp4", "first name is kept");
  assert(uniqueZipName("clip.mp4", used) === "clip_2.mp4", "second name is numbered");
  assert(uniqueZipName("clip.mp4", used) === "clip_3.mp4", "third name keeps counting");

  const unauth = await downloadZipResponse(null, jobIdsFromParam("missing-job"));
  assert(unauth.status === 401, `expected 401, got ${unauth.status}`);
  const unauthBody = await unauth.json();
  assert(unauthBody.error === "Unauthorized", "auth error is visible");

  const missing = await downloadZipResponse("user-a", ["job-does-not-exist"]);
  assert(missing.status === 410, `missing job status ${missing.status}`);
  const missingBody = await missing.json();
  assert(/expired/i.test(missingBody.error), missingBody.error);

  const goneId = `gone-${Date.now()}`;
  createProcessJob(goneId, "user-a");
  updateProcessJob(goneId, { status: "done", outputPath: "/tmp/uniq-zip-missing-output.mp4", filename: "gone.mp4" });
  const gone = await downloadZipResponse("user-a", [goneId]);
  assert(gone.status === 410, `expired file status ${gone.status}`);

  const dir = mkdtempSync(join(tmpdir(), "zip-src-"));
  const first = join(dir, "a.mp4");
  const second = join(dir, "b.mp4");
  writeFileSync(first, "first-video");
  writeFileSync(second, "second-video");
  const id1 = `zip-${Date.now()}-a`;
  const id2 = `zip-${Date.now()}-b`;
  createProcessJob(id1, "user-a");
  createProcessJob(id2, "user-a");
  updateProcessJob(id1, { status: "done", outputPath: first, filename: "clip.mp4" });
  updateProcessJob(id2, { status: "done", outputPath: second, filename: "clip.mp4" });
  mkdirSync("/tmp/uniq-zip", { recursive: true });
  const ok = await downloadZipResponse("user-a", [id1, id2]);
  assert(ok.status === 200, `zip status ${ok.status}`);
  assert(ok.headers.get("content-type") === "application/zip", "content type");
  assert(Number(ok.headers.get("content-length")) > 0, "content length");
  assert(ok.headers.get("cache-control") === "no-store", "no store");
  assert((ok.headers.get("content-disposition") || "").includes("uniq_"), "download name");
  const names = zipNames(Buffer.from(await ok.arrayBuffer()));
  assert(names.includes("clip.mp4") && names.includes("clip_2.mp4"), `names ${names.join(",")}`);
  rmSync(dir, { recursive: true, force: true });
  console.log("zip download ok", names);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
