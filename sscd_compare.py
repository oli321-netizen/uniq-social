#!/usr/bin/env python3 -I
"""
SSCD Video Similarity Comparison Tool
Compares processed video copies against the original using Meta's SSCD model.
Outputs per-frame and aggregate cosine similarity scores.
"""

import sys
import os
import subprocess
import json
import tempfile
import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision.models as models
import torchvision.transforms as transforms
from PIL import Image
import numpy as np

# ─── SSCD Model ───────────────────────────────────────────────────────────────

class SSCDModel(nn.Module):
    def __init__(self, embed_dim=512):
        super().__init__()
        self.backbone = models.resnet50(weights=None)
        self.backbone.fc = nn.Identity()
        self.projector = nn.Linear(2048, embed_dim)

    def forward(self, x):
        features = self.backbone(x)
        embeddings = self.projector(features)
        return F.normalize(embeddings, dim=1)


def load_sscd_model(checkpoint_path):
    """Load SSCD model from Classy Vision checkpoint."""
    state_dict = torch.load(checkpoint_path, map_location='cpu', weights_only=False)

    mapped_state = {}
    for k, v in state_dict.items():
        new_k = k
        new_k = new_k.replace('backbone.initial_block._module.0', 'conv1')
        new_k = new_k.replace('backbone.initial_block._module.1', 'bn1')
        for block_idx in range(4):
            pattern = f'backbone.blocks.{block_idx}.block{block_idx}-'
            if pattern in new_k:
                rest = new_k[len(pattern):]
                sub_idx = rest.split('.')[0]
                remainder = '.'.join(rest.split('.')[1:])
                new_k = f'layer{block_idx+1}.{sub_idx}.{remainder}'
                break
        new_k = new_k.replace('convolutional_block.0', 'conv1')
        new_k = new_k.replace('convolutional_block.1', 'bn1')
        new_k = new_k.replace('convolutional_block.3', 'conv2')
        new_k = new_k.replace('convolutional_block.4', 'bn2')
        new_k = new_k.replace('convolutional_block.6', 'conv3')
        new_k = new_k.replace('.bn.', '.bn3.')

        if new_k.startswith('embeddings.1.'):
            mapped_state[new_k.replace('embeddings.1.', 'projector.')] = v
        else:
            mapped_state[f'backbone.{new_k}'] = v

    model = SSCDModel(512)
    model.load_state_dict(mapped_state, strict=True)
    model.eval()
    return model


# ─── Frame Extraction ─────────────────────────────────────────────────────────

def extract_frames(video_path, num_frames=20, size=288):
    """Extract evenly-spaced frames from a video using ffmpeg."""
    # Get duration
    probe = subprocess.run(
        ['ffprobe', '-v', 'quiet', '-print_format', 'json', '-show_format', video_path],
        capture_output=True, text=True
    )
    info = json.loads(probe.stdout)
    duration = float(info['format']['duration'])

    frames = []
    timestamps = np.linspace(0.5, duration - 0.5, num_frames)

    with tempfile.TemporaryDirectory() as tmpdir:
        for i, ts in enumerate(timestamps):
            if ts < 0:
                ts = 0
            outpath = os.path.join(tmpdir, f'frame_{i:03d}.png')
            subprocess.run(
                ['ffmpeg', '-ss', str(ts), '-i', video_path,
                 '-vframes', '1', '-s', f'{size}x{size}',
                 '-q:v', '2', outpath, '-y'],
                capture_output=True, timeout=30
            )
            if os.path.exists(outpath):
                img = Image.open(outpath).convert('RGB')
                frames.append(img)

    return frames, timestamps


# ─── Embedding Computation ────────────────────────────────────────────────────

def compute_embeddings(model, frames):
    """Compute SSCD embeddings for a list of PIL images."""
    transform = transforms.Compose([
        transforms.Resize((288, 288)),
        transforms.ToTensor(),
        transforms.Normalize(mean=[0.485, 0.456, 0.406],
                             std=[0.229, 0.224, 0.225]),
    ])

    tensors = torch.stack([transform(f) for f in frames])
    with torch.no_grad():
        embeddings = model(tensors)
    return embeddings


# ─── Comparison ───────────────────────────────────────────────────────────────

def compare_videos(model, original_path, copy_paths, num_frames=20):
    """Compare each copy against the original, frame by frame."""
    print(f"\n{'='*70}")
    print(f"SSCD Video Similarity Analysis")
    print(f"{'='*70}")
    print(f"Original: {os.path.basename(original_path)}")
    print(f"Copies:   {len(copy_paths)}")
    print(f"Frames:   {num_frames} per video")
    print(f"{'='*70}\n")

    # Extract and embed original frames
    print(f"Processing original...")
    orig_frames, timestamps = extract_frames(original_path, num_frames)
    orig_embeds = compute_embeddings(model, orig_frames)
    print(f"  Extracted {len(orig_frames)} frames\n")

    results = []

    for copy_path in copy_paths:
        name = os.path.basename(copy_path)
        print(f"Processing {name}...")

        copy_frames, _ = extract_frames(copy_path, num_frames)
        copy_embeds = compute_embeddings(model, copy_frames)

        # Per-frame cosine similarity
        similarities = F.cosine_similarity(orig_embeds[:len(copy_frames)],
                                           copy_embeds[:len(orig_frames)])
        sims = similarities.numpy()

        mean_sim = sims.mean()
        max_sim = sims.max()
        min_sim = sims.min()
        frames_above_90 = (sims >= 0.90).sum()
        frames_above_75 = (sims >= 0.75).sum()
        pct_above_90 = frames_above_90 / len(sims) * 100
        pct_above_75 = frames_above_75 / len(sims) * 100

        # Detection verdict
        if pct_above_90 >= 80:
            verdict = "🔴 FLAGGED (80%+ frames ≥0.90)"
        elif pct_above_75 >= 50:
            verdict = "🟡 BORDERLINE (50%+ frames ≥0.75)"
        else:
            verdict = "🟢 CLEAR (below detection threshold)"

        result = {
            'name': name,
            'mean': float(mean_sim),
            'max': float(max_sim),
            'min': float(min_sim),
            'pct_above_90': float(pct_above_90),
            'pct_above_75': float(pct_above_75),
            'verdict': verdict,
            'per_frame': sims.tolist()
        }
        results.append(result)

        print(f"  Mean similarity:  {mean_sim:.4f}")
        print(f"  Max similarity:   {max_sim:.4f}")
        print(f"  Min similarity:   {min_sim:.4f}")
        print(f"  Frames ≥0.90:     {frames_above_90}/{len(sims)} ({pct_above_90:.0f}%)")
        print(f"  Frames ≥0.75:     {frames_above_75}/{len(sims)} ({pct_above_75:.0f}%)")
        print(f"  Verdict:          {verdict}")
        print()

    # Cross-copy comparison
    if len(copy_paths) > 1:
        print(f"\n{'='*70}")
        print(f"Cross-Copy Similarity (copy vs copy)")
        print(f"{'='*70}\n")

        all_copy_embeds = []
        for copy_path in copy_paths:
            frames, _ = extract_frames(copy_path, num_frames)
            embeds = compute_embeddings(model, frames)
            all_copy_embeds.append(embeds)

        for i in range(len(copy_paths)):
            for j in range(i+1, len(copy_paths)):
                n = min(len(all_copy_embeds[i]), len(all_copy_embeds[j]))
                sims = F.cosine_similarity(all_copy_embeds[i][:n], all_copy_embeds[j][:n])
                mean = sims.mean().item()
                print(f"  {os.path.basename(copy_paths[i])} vs {os.path.basename(copy_paths[j])}: {mean:.4f}")

    # Summary
    print(f"\n{'='*70}")
    print(f"SUMMARY")
    print(f"{'='*70}")
    print(f"Detection threshold: 0.75 cosine similarity")
    print(f"Instagram flags if: 80%+ frames ≥0.90, borderline if 50%+ ≥0.75\n")

    for r in results:
        print(f"  {r['name']}: mean={r['mean']:.4f} | {r['verdict']}")

    print(f"\n{'='*70}\n")

    return results


# ─── Main ─────────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print("Usage: python3 sscd_compare.py <original_video> <copy1> [copy2] [copy3] ...")
        sys.exit(1)

    checkpoint = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              'sscd_disc_mixup.classy.pt')
    if not os.path.exists(checkpoint):
        print(f"Error: SSCD checkpoint not found at {checkpoint}")
        sys.exit(1)

    print("Loading SSCD model...")
    model = load_sscd_model(checkpoint)
    print("Model loaded.\n")

    original = sys.argv[1]
    copies = sys.argv[2:]

    results = compare_videos(model, original, copies, num_frames=20)

    # Save JSON results
    out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sscd_results.json')
    with open(out_path, 'w') as f:
        json.dump(results, f, indent=2)
    print(f"Results saved to {out_path}")
