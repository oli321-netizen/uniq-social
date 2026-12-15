const MAX = 2;
let active = 0;
const waiting: Array<() => void> = [];

export async function withFfmpegSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX) {
    await new Promise<void>((resolve) => {
      waiting.push(() => {
        active += 1;
        resolve();
      });
    });
  } else {
    active += 1;
  }
  try {
    return await fn();
  } finally {
    active -= 1;
    const next = waiting.shift();
    if (next) next();
  }
}

export function ffmpegSlotSnapshot() {
  return { active, waiting: waiting.length };
}
