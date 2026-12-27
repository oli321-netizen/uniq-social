"use client";

import { useState, type DragEvent, type RefObject } from "react";
import { Download, Loader2, Upload } from "lucide-react";
import FlashGallery from "./FlashGallery";

export type ProcessorSettings = {
  trimMin: number;
  trimMax: number;
  cutsMin: number;
  cutsMax: number;
  zoomMin: number;
  zoomMax: number;
  grain: boolean;
  grainIntensity: number;
  sharpen: boolean;
  sharpenAmount: number;
  mirror: boolean;
  thumbnailRandomise: boolean;
  hiddenEmoji: boolean;
  speedShift: boolean;
  cropOffset: boolean;
  hueShift: boolean;
  audioPitchShift: boolean;
  audioNoiseFloor: boolean;
  colourChannelShift: boolean;
  encodingProfileRandom: boolean;
  audioBitrateRandom: boolean;
  durationPad: boolean;
  borderPad: boolean;
  frameRateShift: boolean;
  noiseSeed: boolean;
  gopScatter: boolean;
  chromaJitter: boolean;
  resolutionShift: boolean;
  colourGrade: boolean;
  spatialShift: boolean;
  firstFrameHammer: boolean;
};

type Profile = "capcut" | "snapchat" | "iphone" | "random";
type Output = { url: string; filename: string };
type VideoRow = {
  id: string;
  name: string;
  size: string;
  status: "pending" | "processing" | "done" | "error";
  progress: number;
  stage?: string;
  file: File;
  outputs?: Output[];
  durationSec?: number;
  chips?: string[];
  completedCopies?: number;
};

export async function pollProcessJob(jobId: string, onProgress?: (progress: number, stage?: string) => void): Promise<{ url: string; filename: string }> {
  for (;;) {
    const res = await fetch(`/api/process/${jobId}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) throw new Error(data.error || "Unauthorized");
    if (!res.ok) throw new Error(data.error || "Processing failed");
    if (typeof data.progress === "number") onProgress?.(data.progress, data.stage || "");
    if (data.status === "failed") throw new Error(data.error || "Processing failed");
    if (data.status === "done" && data.resultUrl) {
      // Return the server URL directly instead of downloading the blob into memory.
      // This prevents browser OOM when processing many 4K videos — blobs are only
      // fetched on-demand when the user downloads.
      return { url: data.resultUrl, filename: data.filename || "uniq.mp4" };
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
}

function clock(seconds?: number) {
  if (!seconds || !Number.isFinite(seconds)) return "—";
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function Toggle({ on, label, detail, onClick }: { on: boolean; label: string; detail?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center justify-between gap-3 py-1.5 text-left text-[13px] text-[#c9cbd8]">
      <span>
        <span className="block">{label}</span>
        {detail ? <span className="block text-[11px] text-[#8a8ea3]">{detail}</span> : null}
      </span>
      <span className={`relative h-4 w-7 shrink-0 rounded-full ${on ? "bg-[#7c5cff]" : "bg-[#2a2e42]"}`} aria-pressed={on}>
        <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${on ? "left-3.5" : "left-0.5 bg-[#9a9eb2]"}`} />
      </span>
    </button>
  );
}

function Num({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label className="grid grid-cols-[88px_1fr] items-center gap-2 py-1 text-[12.5px] text-[#c9cbd8]">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={value}
        aria-label={label}
        onChange={(event) => {
          const raw = event.target.value.replace(/[^0-9.]/g, "");
          onChange(raw === "" ? 0 : Number(raw));
        }}
        onFocus={(event) => event.target.select()}
        className="w-full rounded-[5px] border border-[#262a3c] bg-[#0d0f19] px-2 py-1 text-right text-[12px] tabular-nums outline-none"
      />
    </label>
  );
}

export default function ProcessView(props: {
  videos: VideoRow[];
  settings: ProcessorSettings;
  setSettings: (next: ProcessorSettings) => void;
  metadata: Profile[];
  setMetadata: (next: Profile[]) => void;
  copies: number;
  setCopies: (next: number) => void;
  fileRef: RefObject<HTMLInputElement>;
  onDrop: (event: DragEvent) => void;
  addFiles: (files: File[]) => void;
  removeVideo: (id: string) => void;
  clearAll: () => void;
  processAll: () => void;
  isProcessing: boolean;
  pendingCount: number;
  doneCount: number;
  credits: number;
  unlimited: boolean;
  selectedRows: string[];
  setSelectedRows: (next: string[] | ((rows: string[]) => string[])) => void;
  onPreview: (video: VideoRow, index: number) => void;
  settingsOpen: boolean;
  setSettingsOpen: (open: boolean) => void;
  showProcessMore: boolean;
  clearCompleted: () => void;
  onNeedCredits: () => void;
  captionsEnabled: boolean;
  setCaptionsEnabled: (v: boolean) => void;
  captionText: string;
  captionStyle: "classic" | "word" | "karaoke";
  setCaptionStyle: (v: "classic" | "word" | "karaoke") => void;
  captionPosition: "bottom" | "center" | "top";
  setCaptionPosition: (v: "bottom" | "center" | "top") => void;
  captionFontSize: number;
  setCaptionFontSize: (v: number) => void;
  captionAllCaps: boolean;
  setCaptionAllCaps: (v: boolean) => void;
  isTranscribing: boolean;
  transcribeVideo: () => void;
  captionVariants: string[];
  isGeneratingVariants: boolean;
  generateVariants: () => void;
  showCaptionSettings: boolean;
  setShowCaptionSettings: (v: boolean) => void;
  hasVideos: boolean;
  keyframeZoom: boolean;
  setKeyframeZoom: (value: boolean) => void;
  pictureFlash: boolean;
  setPictureFlash: (value: boolean) => void;
  pictureFiles: File[];
  setPictureFiles: (files: File[]) => void;
  ogMode: boolean;
  setOgMode: (value: boolean) => void;
}) {
  const [zipNote, setZipNote] = useState("");
  const [zipError, setZipError] = useState("");
  const { settings } = props;

  const rows = props.videos.flatMap((video, videoIndex) => {
    if (video.outputs && video.outputs.length > 0) {
      return video.outputs.map((output, index) => ({
        id: `${video.id}:${index}`,
        video,
        output,
        index,
        title: `Variant ${String(videoIndex + 1).padStart(2, "0")}${video.outputs && video.outputs.length > 1 ? `.${index + 1}` : ""}`,
      }));
    }
    return [{ id: `${video.id}:0`, video, output: undefined as Output | undefined, index: 0, title: video.name }];
  });
  const rowIds = rows.map((row) => row.id);
  const selected = props.selectedRows.filter((id) => rowIds.includes(id));
  const totalOutputs = props.videos.reduce((sum, video) => sum + (video.outputs?.length || 0), 0);
  const processing = props.videos.some((video) => video.status === "processing");

  function patch(partial: Partial<ProcessorSettings>) {
    props.setSettings({ ...settings, ...partial });
  }

  function toggleProfile(name: Profile) {
    if (name === "random") {
      props.setMetadata(["random"]);
      return;
    }
    const on = props.metadata.includes(name);
    if (on) {
      const next = props.metadata.filter((item) => item !== name);
      props.setMetadata(next.length === 0 ? ["random"] : next);
      return;
    }
    props.setMetadata([...props.metadata.filter((item) => item !== "random"), name]);
  }

  function setCopyCount(value: number) {
    props.setCopies(Math.max(1, Math.min(100, value)));
  }

  function downloadZip() {
    const chosen = rows.filter((row) => row.output && (selected.length === 0 || selected.includes(row.id)));
    const ids = chosen.flatMap((row) => {
      const match = row.output?.url.match(/\/api\/process\/([^/]+)\/file/);
      return match ? [decodeURIComponent(match[1])] : [];
    });
    if (ids.length === 0) {
      setZipNote("");
      setZipError("No finished videos to download.");
      return;
    }
    if (ids.length > 20) {
      setZipNote("");
      setZipError("Choose 20 videos or fewer.");
      return;
    }
    setZipError("");
    setZipNote("Preparing zip…");
    const link = document.createElement("a");
    link.href = `/api/download-zip?jobs=${ids.map(encodeURIComponent).join(",")}`;
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => setZipNote((current) => (current === "Preparing zip…" ? "" : current)), 2500);
  }

  const cost = props.pendingCount * props.copies;
  const canRun = props.pendingCount > 0 && !props.isProcessing && (props.unlimited || props.credits >= cost);

  function statusLabel(status: VideoRow["status"]) {
    if (status === "processing") return "Processing";
    if (status === "done") return "Done";
    if (status === "error") return "Failed";
    return "Queued";
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col gap-3 px-3 py-4 sm:px-4">
      <div
        onDrop={props.onDrop}
        onDragOver={(event) => event.preventDefault()}
        onClick={() => props.fileRef.current?.click()}
        className="flex cursor-pointer items-center gap-3 rounded-[10px] border border-dashed border-[#2c3046] bg-[#0d0f19] px-4 py-4"
      >
        <input ref={props.fileRef} type="file" multiple accept="video/*" className="hidden" onChange={(event) => { if (event.target.files) props.addFiles(Array.from(event.target.files)); }} />
        <Upload className="h-4 w-4 shrink-0 text-[#8a8ea3]" />
        <div className="min-w-0">
          <p className="text-[13px]">Upload a video</p>
          <p className="text-[12px] text-[#8a8ea3]">or drop a file here</p>
        </div>
      </div>

      <div className="overflow-hidden rounded-[10px] border border-[#1e2130] bg-[#10121c]">
        {props.videos.length === 0 && (
          <p className="px-3 py-6 text-center text-[12px] text-[#8a8ea3]">No videos yet.</p>
        )}
        {props.videos.map((video) => (
          <div key={video.id} className="flex items-center gap-3 border-t border-[#191c2a] px-3 py-2.5 first:border-t-0">
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px]">{video.name}</p>
              <p className="text-[12px] text-[#8a8ea3]">{video.size}{video.durationSec ? ` · ${clock(video.durationSec)}` : ""}</p>
              {video.status === "processing" && (
                <div className="mt-1.5">
                  <div className="h-1.5 overflow-hidden rounded-full bg-[#1e2130]">
                    <div className="h-full rounded-full bg-[#7c5cff] transition-all duration-500 ease-out" style={{ width: `${video.progress}%` }} />
                  </div>
                  {video.stage && (
                    <p className="mt-1 flex items-center gap-1.5 text-[11px] text-[#8a8ea3]">
                      <Loader2 className="h-3 w-3 animate-spin text-[#7c5cff]" />
                      {video.stage} · {video.progress}%
                    </p>
                  )}
                </div>
              )}
            </div>
            <span className={`shrink-0 text-[12px] ${video.status === "error" ? "text-red-300" : "text-[#8a8ea3]"}`}>{statusLabel(video.status)}</span>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              {video.outputs?.map((output, index) => (
                <span key={output.url} className="inline-flex items-center gap-2">
                  <button type="button" className="text-[12px] text-[#8a8ea3]" onClick={() => props.onPreview(video, index)}>Preview</button>
                  <a href={output.url.includes("?") ? `${output.url}&download=1` : `${output.url}?download=1`} download={output.filename} className="text-[12px] text-[#c9bcff]">Download{video.outputs && video.outputs.length > 1 ? ` ${index + 1}` : ""}</a>
                </span>
              ))}
              {video.status === "pending" && (
                <button type="button" className="text-[12px] text-[#8a8ea3]" onClick={() => props.removeVideo(video.id)}>Remove</button>
              )}
            </div>
          </div>
        ))}
      </div>

      {totalOutputs > 1 && (
        <div className="flex items-center justify-end gap-3">
          {zipError ? <span className="text-[12px] text-red-300">{zipError}</span> : zipNote ? <span className="text-[12px] text-[#8a8ea3]">{zipNote}</span> : null}
          <button type="button" onClick={downloadZip} className="text-[12px] text-[#c9bcff]">
            <Download className="mr-1 inline h-3.5 w-3.5" />Download zip
          </button>
        </div>
      )}

      <div className="flex items-center justify-between rounded-[10px] border border-[#1e2130] bg-[#10121c] px-3 py-2 text-[13px]">
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-[#8a8ea3]">Mode</span>
        </div>
        <div className="inline-flex items-center rounded-[6px] border border-[#262a3c] overflow-hidden">
          <button type="button" className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${!props.ogMode ? "bg-purple-600/80 text-white" : "text-[#6a6e83] hover:text-[#9a9eb2]"}`} onClick={() => props.setOgMode(false)}>New</button>
          <button type="button" className={`px-2.5 py-1 text-[11px] font-medium transition-colors ${props.ogMode ? "bg-purple-600/80 text-white" : "text-[#6a6e83] hover:text-[#9a9eb2]"}`} onClick={() => props.setOgMode(true)}>OG</button>
        </div>
      </div>

      <div className="flex items-center justify-between rounded-[10px] border border-[#1e2130] bg-[#10121c] px-3 py-2 text-[13px]">
        <span>Copies</span>
        <span className="inline-flex items-center rounded-[6px] border border-[#262a3c]">
          <button type="button" aria-label="Fewer copies" className="h-[22px] w-6 text-[#9a9eb2]" onClick={() => setCopyCount(props.copies - 1)}>−</button>
          <b className="w-6 text-center text-[13px] font-medium">{props.copies}</b>
          <button type="button" aria-label="More copies" className="h-[22px] w-6 text-[#9a9eb2]" onClick={() => setCopyCount(props.copies + 1)}>+</button>
        </span>
      </div>

      <div className="rounded-[10px] border border-[#1e2130] bg-[#10121c] px-3 py-2">
        <Toggle label="Zoom" on={props.keyframeZoom} onClick={() => props.setKeyframeZoom(!props.keyframeZoom)} />
        <div>
          <Toggle label="Picture flash" detail="Inserts your image for 1 frame at a random point" on={props.pictureFlash} onClick={() => { if (props.pictureFlash) { props.setPictureFlash(false); props.setPictureFiles([]); } else { props.setPictureFlash(true); } }} />
          {props.pictureFlash && (
            <div className="mt-1.5 ml-1 space-y-2">
              {/* Selected images for this batch */}
              {props.pictureFiles.length > 0 && (
                <div className="space-y-0.5">
                  <p className="text-[10px] text-[#6a6e83] mb-1">Selected for this batch:</p>
                  {props.pictureFiles.map((f, i) => (
                    <div key={`${f.name}-${i}`} className="flex items-center gap-2 text-[12px] text-[#8a8ea3]">
                      <span className="truncate max-w-[140px]">{f.name}</span>
                      <button type="button" className="text-red-400 hover:text-red-300 text-[11px]" onClick={() => props.setPictureFiles(props.pictureFiles.filter((_, j) => j !== i))}>×</button>
                    </div>
                  ))}
                </div>
              )}
              {/* Upload new */}
              <label className="flex cursor-pointer items-center gap-1.5 rounded-[6px] border border-dashed border-[#262a3c] px-2 py-1.5 text-[11px] text-[#8a8ea3] hover:border-purple-500/40 hover:text-[#c9cbd8] transition-colors">
                <Upload className="h-3 w-3" />
                {props.pictureFiles.length === 0 ? "Upload images (jpg/png/webp)" : "Add more"}
                <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" onChange={(e) => { const files = Array.from(e.target.files || []); if (files.length > 0) props.setPictureFiles([...props.pictureFiles, ...files]); e.target.value = ""; }} />
              </label>
              {/* Saved gallery */}
              <FlashGallery
                selectedFiles={props.pictureFiles}
                onAddFiles={(files) => props.setPictureFiles([...props.pictureFiles, ...files])}
              />
              {props.pictureFiles.length > 1 && (
                <p className="text-[10px] text-[#6a6e83]">Each copy gets a different image — some may get a double flash</p>
              )}
            </div>
          )}
        </div>
      </div>

      <details className="rounded-[10px] border border-[#1e2130] bg-[#10121c] px-3 py-2">
        <summary className="cursor-pointer text-[13px] text-[#c9cbd8]">Advanced</summary>
        <div className="mt-2 border-t border-[#1e2130] pt-2">
          <p className="py-1 text-[12px] text-[#8a8ea3]">Edits</p>
          <Toggle label="Mirror" on={settings.mirror} onClick={() => patch({ mirror: !settings.mirror })} />
          <Toggle label="Film grain" on={settings.grain} onClick={() => patch({ grain: !settings.grain })} />
          <Toggle label="Sharpen" on={settings.sharpen} onClick={() => patch({ sharpen: !settings.sharpen })} />

          <p className="mt-3 py-1 text-[12px] text-[#8a8ea3]">Preset</p>
          <div className="grid grid-cols-2 gap-1 rounded-[7px] border border-[#262a3c] bg-[#0d0f19] p-0.5">
            {([
              ["iphone", "iPhone"],
              ["capcut", "CapCut"],
              ["snapchat", "Snapchat"],
              ["random", "Random"],
            ] as const).map(([id, label]) => (
              <button key={id} type="button" aria-pressed={props.metadata.includes(id)} onClick={() => toggleProfile(id)} className={`rounded-[5px] px-2 py-1.5 text-[12px] ${props.metadata.includes(id) ? "bg-[#1d2034] text-white" : "text-[#9a9eb2]"}`}>
                {label}
              </button>
            ))}
          </div>

          <p className="mt-3 py-1 text-[12px] text-[#8a8ea3]">Anti-detect</p>
          <Toggle label="Hidden overlay" on={settings.hiddenEmoji} onClick={() => patch({ hiddenEmoji: !settings.hiddenEmoji })} />
          <Toggle label="Speed shift" on={settings.speedShift} onClick={() => patch({ speedShift: !settings.speedShift })} />
          <Toggle label="Crop offset" on={settings.cropOffset} onClick={() => patch({ cropOffset: !settings.cropOffset })} />
          <Toggle label="Hue shift" on={settings.hueShift} onClick={() => patch({ hueShift: !settings.hueShift })} />
          <Toggle label="Randomise thumbnail" on={settings.thumbnailRandomise} onClick={() => patch({ thumbnailRandomise: !settings.thumbnailRandomise })} />
          <Toggle label="Audio pitch shift" on={settings.audioPitchShift} onClick={() => patch({ audioPitchShift: !settings.audioPitchShift })} />
          <Toggle label="Audio noise floor" on={settings.audioNoiseFloor} onClick={() => patch({ audioNoiseFloor: !settings.audioNoiseFloor })} />
          <Toggle label="Audio bitrate jitter" on={settings.audioBitrateRandom} onClick={() => patch({ audioBitrateRandom: !settings.audioBitrateRandom })} />
          <Toggle label="Colour channel shift" on={settings.colourChannelShift} onClick={() => patch({ colourChannelShift: !settings.colourChannelShift })} />
          <Toggle label="Encoding profile random" on={settings.encodingProfileRandom} onClick={() => patch({ encodingProfileRandom: !settings.encodingProfileRandom })} />
          <Toggle label="Border pad" on={settings.borderPad} onClick={() => patch({ borderPad: !settings.borderPad })} />
          <Toggle label="Duration pad" on={settings.durationPad} onClick={() => patch({ durationPad: !settings.durationPad })} />
          <Toggle label="Chroma jitter" on={settings.chromaJitter} onClick={() => patch({ chromaJitter: !settings.chromaJitter })} />
          <Toggle label="Frame rate shift" on={settings.frameRateShift} onClick={() => patch({ frameRateShift: !settings.frameRateShift })} />
          <Toggle label="Noise seed" on={settings.noiseSeed} onClick={() => patch({ noiseSeed: !settings.noiseSeed })} />
          <Toggle label="GOP scatter" on={settings.gopScatter} onClick={() => patch({ gopScatter: !settings.gopScatter })} />
          <Toggle label="Resolution shift" detail="Micro-resize breaks perceptual hash" on={settings.resolutionShift} onClick={() => patch({ resolutionShift: !settings.resolutionShift })} />
          <Toggle label="Colour grading" detail="Curves-style shadow/highlight shift" on={settings.colourGrade} onClick={() => patch({ colourGrade: !settings.colourGrade })} />
          <Toggle label="Spatial shift" detail="Displaces pixel positions" on={settings.spatialShift} onClick={() => patch({ spatialShift: !settings.spatialShift })} />
          <Toggle label="First frame hammer" detail="Heavy transform on thumbnail frame" on={settings.firstFrameHammer} onClick={() => patch({ firstFrameHammer: !settings.firstFrameHammer })} />

          <p className="mt-3 py-1 text-[12px] text-[#8a8ea3]">Captions</p>
          <button
            type="button"
            disabled={props.isTranscribing || !props.hasVideos}
            onClick={props.transcribeVideo}
            className="w-full rounded-[7px] border border-[#262a3c] bg-[#0d0f19] px-3 py-2 text-[12px] text-[#c9cbd8] disabled:opacity-40"
          >
            {props.isTranscribing ? <span className="flex items-center justify-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Transcribing</span> : props.captionText ? "Re-transcribe" : "Transcribe"}
          </button>
          {props.captionText && (
            <div className="mt-2 space-y-2">
              <Toggle label="Burn captions" on={props.captionsEnabled} onClick={() => props.setCaptionsEnabled(!props.captionsEnabled)} />
              <div className="grid grid-cols-3 gap-1">
                {(["classic", "word", "karaoke"] as const).map((style) => (
                  <button key={style} type="button" onClick={() => props.setCaptionStyle(style)} className={`rounded-[5px] border border-[#262a3c] px-2 py-1 text-[12px] capitalize ${props.captionStyle === style ? "bg-[#1d2034] text-white" : "text-[#9a9eb2]"}`}>{style}</button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(["top", "center", "bottom"] as const).map((position) => (
                  <button key={position} type="button" onClick={() => props.setCaptionPosition(position)} className={`rounded-[5px] border border-[#262a3c] px-2 py-1 text-[12px] capitalize ${props.captionPosition === position ? "bg-[#1d2034] text-white" : "text-[#9a9eb2]"}`}>{position}</button>
                ))}
              </div>
              <Num label="Font size" value={props.captionFontSize} onChange={(value) => props.setCaptionFontSize(Math.max(12, Math.min(72, Math.round(value))))} />
              <Toggle label="All caps" on={props.captionAllCaps} onClick={() => props.setCaptionAllCaps(!props.captionAllCaps)} />
              <button type="button" disabled={props.isGeneratingVariants} onClick={props.generateVariants} className="w-full rounded-[7px] border border-[#262a3c] px-3 py-2 text-[12px] text-[#c9cbd8] disabled:opacity-40">
                {props.isGeneratingVariants ? "Generating" : "Caption variants"}
              </button>
              {props.captionVariants.map((line, index) => (
                <p key={index} className="rounded-[5px] border border-[#262a3c] px-2 py-1 text-[12px] text-[#c4c7d6]">{line}</p>
              ))}
              <p className="max-h-24 overflow-y-auto text-[12px] text-[#8a8ea3]">{props.captionText}</p>
            </div>
          )}

          <p className="mt-3 py-1 text-[12px] text-[#8a8ea3]">Manual</p>
          <Num label="Trim min (s)" value={settings.trimMin} onChange={(trimMin) => patch({ trimMin })} />
          <Num label="Trim max (s)" value={settings.trimMax} onChange={(trimMax) => patch({ trimMax })} />
          <Num label="Cuts min" value={settings.cutsMin} onChange={(cutsMin) => patch({ cutsMin: Math.round(cutsMin) })} />
          <Num label="Cuts max" value={settings.cutsMax} onChange={(cutsMax) => patch({ cutsMax: Math.round(cutsMax) })} />
          <Num label="Zoom min (%)" value={settings.zoomMin} onChange={(zoomMin) => patch({ zoomMin })} />
          <Num label="Zoom max (%)" value={settings.zoomMax} onChange={(zoomMax) => patch({ zoomMax })} />
          <Num label="Grain amount" value={settings.grainIntensity} onChange={(grainIntensity) => patch({ grainIntensity })} />
          <Num label="Sharpen amount" value={settings.sharpenAmount} onChange={(sharpenAmount) => patch({ sharpenAmount })} />
        </div>
      </details>

      <button type="button" disabled={!canRun} onClick={props.processAll} className={`w-full rounded-[7px] bg-[#7c5cff] py-2 text-[13px] text-white ${canRun ? "" : "cursor-not-allowed opacity-40"}`}>
        {props.isProcessing ? "Processing" : "Generate"}
      </button>
      <p className="text-center text-[12px] text-[#8a8ea3]">Cost {cost} credit{cost === 1 ? "" : "s"}</p>
      {props.pendingCount > 0 && !props.isProcessing && !props.unlimited && props.credits < cost && (
        <p className="text-center text-[12px] text-red-300">
          Need {cost} credits, you have {props.credits}.{" "}
          <button type="button" className="underline" onClick={props.onNeedCredits}>View plans</button>
        </p>
      )}
      {props.showProcessMore && props.doneCount > 0 && !props.isProcessing && (
        <button type="button" onClick={props.clearCompleted} className="text-[12px] text-[#8a8ea3]">Clear finished</button>
      )}
      {processing && <p className="text-[12px] text-[#8a8ea3]">Processing. Keep this tab open.</p>}
    </div>
  );
}
