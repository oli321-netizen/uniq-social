"use client";

import { useEffect, useState, useCallback } from "react";
import { Loader2, Trash2, Plus, Image as ImageIcon } from "lucide-react";

type SavedImage = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: string;
  userId: string;
};

export default function FlashGallery({
  selectedFiles,
  onAddFiles,
}: {
  selectedFiles: File[];
  onAddFiles: (files: File[]) => void;
}) {
  const [images, setImages] = useState<SavedImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const fetchImages = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/flash-images");
      if (res.ok) {
        const data = await res.json();
        setImages(data.images || []);
      }
    } catch { /* ignore */ }
    setLoading(false);
  }, []);

  useEffect(() => { fetchImages(); }, [fetchImages]);

  const handleSaveNew = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    for (const file of files) {
      const formData = new FormData();
      formData.append("image", file);
      try {
        const res = await fetch("/api/flash-images", { method: "POST", body: formData });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          alert(data.error || "Upload failed");
        }
      } catch { alert("Upload failed"); }
    }
    await fetchImages();
    setUploading(false);
    e.target.value = "";
  };

  const handleDelete = async (id: string) => {
    setDeleting(id);
    try {
      await fetch("/api/flash-images", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      setImages((prev) => prev.filter((img) => img.id !== id));
    } catch { /* ignore */ }
    setDeleting(null);
  };

  const handleSelect = async (img: SavedImage) => {
    // Fetch the image data and create a File object
    try {
      const res = await fetch(`/api/flash-images/${img.id}`);
      if (!res.ok) return;
      const blob = await res.blob();
      const file = new File([blob], img.name, { type: img.mimeType });
      onAddFiles([file]);
    } catch { /* ignore */ }
  };

  if (images.length === 0 && !loading) {
    return (
      <div className="flex items-center gap-2">
        <label className="flex cursor-pointer items-center gap-1.5 rounded-[6px] border border-dashed border-[#262a3c] px-2 py-1.5 text-[11px] text-[#8a8ea3] hover:border-purple-500/40 hover:text-[#c9cbd8] transition-colors">
          <Plus className="h-3 w-3" />
          Save to gallery
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" onChange={handleSaveNew} />
        </label>
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <button
        type="button"
        className="flex items-center gap-1.5 text-[11px] text-[#8a8ea3] hover:text-[#c9cbd8] transition-colors"
        onClick={() => setExpanded(!expanded)}
      >
        <ImageIcon className="h-3 w-3" />
        Saved images ({images.length})
        <span className="text-[10px]">{expanded ? "▲" : "▼"}</span>
      </button>

      {expanded && (
        <div className="space-y-2">
          {loading ? (
            <div className="flex items-center gap-1.5 text-[11px] text-[#6a6e83]">
              <Loader2 className="h-3 w-3 animate-spin" /> Loading...
            </div>
          ) : (
            <>
              <div className="grid grid-cols-4 gap-1.5">
                {images.map((img) => {
                  const alreadySelected = selectedFiles.some((f) => f.name === img.name);
                  return (
                    <div key={img.id} className="relative group">
                      <button
                        type="button"
                        className={`w-full aspect-square rounded-[6px] overflow-hidden border transition-colors ${
                          alreadySelected
                            ? "border-purple-500 ring-1 ring-purple-500/40"
                            : "border-[#262a3c] hover:border-purple-500/40"
                        }`}
                        onClick={() => !alreadySelected && handleSelect(img)}
                        title={alreadySelected ? "Already selected" : `Add ${img.name}`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={`/api/flash-images/${img.id}`}
                          alt={img.name}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                        {alreadySelected && (
                          <div className="absolute inset-0 bg-purple-500/20 flex items-center justify-center">
                            <span className="text-[10px] text-white font-medium">✓</span>
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        className="absolute top-0.5 right-0.5 p-0.5 rounded bg-black/60 text-red-400 hover:text-red-300 opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={(e) => { e.stopPropagation(); handleDelete(img.id); }}
                        title="Delete from gallery"
                      >
                        {deleting === img.id ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : (
                          <Trash2 className="h-2.5 w-2.5" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 rounded-[6px] border border-dashed border-[#262a3c] px-2 py-1.5 text-[11px] text-[#8a8ea3] hover:border-purple-500/40 hover:text-[#c9cbd8] transition-colors">
                  {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : <Plus className="h-3 w-3" />}
                  Save to gallery
                  <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="hidden" onChange={handleSaveNew} disabled={uploading} />
                </label>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
