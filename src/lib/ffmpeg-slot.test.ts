import { ffmpegSlotSnapshot, withFfmpegSlot } from "@/lib/ffmpeg-slot";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function main() {
  let running = 0;
  let peak = 0;
  const tasks = Array.from({ length: 5 }, (_, index) =>
    withFfmpegSlot(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 40));
      running -= 1;
      return index;
    })
  );
  const results = await Promise.all(tasks);
  assert(results.length === 5, "all queued work finished");
  assert(peak <= 2, `more than 2 ffmpeg slots ran at once (${peak})`);
  assert(ffmpegSlotSnapshot().active === 0, "slots were not released");
  console.log("ffmpeg slot ok", { peak });
}

const entry = process.argv[1] || "";
if (entry.endsWith("ffmpeg-slot.test.ts")) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
