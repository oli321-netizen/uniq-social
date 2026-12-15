export type ProcessStatus = "queued" | "processing" | "done" | "failed";

export type ProcessJob = {
  id: string;
  userId: string;
  status: ProcessStatus;
  progress: number;
  stage: string;
  error: string;
  outputPath: string;
  filename: string;
  createdAt: number;
};

const jobs = new Map<string, ProcessJob>();

export function createProcessJob(id: string, userId: string): ProcessJob {
  const job: ProcessJob = {
    id,
    userId,
    status: "queued",
    progress: 0,
    stage: "",
    error: "",
    outputPath: "",
    filename: `uniq_${Date.now()}.mp4`,
    createdAt: Date.now(),
  };
  jobs.set(id, job);
  return job;
}

export function getProcessJob(id: string) {
  return jobs.get(id) || null;
}

export function updateProcessJob(id: string, patch: Partial<ProcessJob>) {
  const job = jobs.get(id);
  if (!job) return null;
  Object.assign(job, patch);
  return job;
}
