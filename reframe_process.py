#!/usr/bin/env python3 -I
"""
Apply SSCD-beating reframe edits to an already-edited video.
Adds: random zoom 125-135% with random pan + slight rotation ±2-4°
Each copy gets different reframe parameters.
"""

import subprocess
import sys
import os
import json
import random
import math

def probe_video(path):
    r = subprocess.run(
        ['ffprobe', '-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', path],
        capture_output=True, text=True
    )
    data = json.loads(r.stdout)
    fmt = data['format']
    vs = next(s for s in data['streams'] if s['codec_type'] == 'video')
    has_audio = any(s['codec_type'] == 'audio' for s in data['streams'])
    w, h = int(vs['width']), int(vs['height'])
    duration = float(fmt['duration'])
    fps = vs.get('r_frame_rate', '30/1')
    return w, h, duration, fps, has_audio

def process_copy(input_path, output_path, copy_num, total_copies):
    w, h, duration, fps, has_audio = probe_video(input_path)

    # Random reframe parameters — different per copy
    zoom = random.uniform(1.25, 1.35)  # 125-135% zoom
    rot_deg = random.uniform(2.0, 4.0) * random.choice([-1, 1])  # ±2-4°

    # Calculate crop dimensions after zoom
    crop_w = int(w / zoom)
    crop_h = int(h / zoom)

    # Ensure even dimensions
    crop_w = crop_w - (crop_w % 2)
    crop_h = crop_h - (crop_h % 2)

    # Random pan position (where within the frame to crop from)
    max_x = w - crop_w
    max_y = h - crop_h
    pan_x = random.randint(0, max(0, max_x))
    pan_y = random.randint(0, max(0, max_y))

    # After rotation, we need to crop a bit more to remove black corners
    # Rotation of angle θ on a rectangle requires cropping by factor cos(θ) + sin(θ)
    rot_rad = abs(rot_deg) * math.pi / 180
    # Extra crop needed to remove black corners after rotation
    extra_crop = 1.0 / (math.cos(rot_rad) - math.sin(rot_rad) * min(crop_w, crop_h) / max(crop_w, crop_h))
    # Simplified: just add a small safety margin
    safety_crop_w = int(crop_w * 0.02)
    safety_crop_h = int(crop_h * 0.02)

    # Build filter chain
    # 1. Crop (zoom + pan)
    # 2. Rotate
    # 3. Crop again to remove rotation black edges
    # 4. Scale back to original dimensions

    final_w = w - (w % 2)
    final_h = h - (h % 2)

    vf_parts = []

    # Step 1: Crop to zoom area
    vf_parts.append(f"crop={crop_w}:{crop_h}:{pan_x}:{pan_y}")

    # Step 2: Rotate (in radians)
    rot_rad_val = rot_deg * math.pi / 180
    vf_parts.append(f"rotate={rot_rad_val:.6f}:fillcolor=black")

    # Step 3: Crop out the black corners from rotation
    post_rot_w = crop_w - safety_crop_w * 2
    post_rot_h = crop_h - safety_crop_h * 2
    post_rot_w = post_rot_w - (post_rot_w % 2)
    post_rot_h = post_rot_h - (post_rot_h % 2)
    vf_parts.append(f"crop={post_rot_w}:{post_rot_h}")

    # Step 4: Scale back to original size
    vf_parts.append(f"scale={final_w}:{final_h}:flags=lanczos")

    vf = ",".join(vf_parts)

    cmd = ['ffmpeg', '-y', '-i', input_path]

    # Video encoding
    cmd += ['-vf', vf]
    cmd += ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18']
    cmd += ['-profile:v', 'high', '-level', '4.1']
    cmd += ['-pix_fmt', 'yuv420p']

    # Audio copy
    if has_audio:
        cmd += ['-c:a', 'copy']

    cmd += ['-movflags', '+faststart']
    cmd += [output_path]

    print(f"\n  Copy {copy_num}: zoom={zoom:.0%} pan=({pan_x},{pan_y}) rot={rot_deg:+.1f}°")
    print(f"  Crop: {crop_w}x{crop_h} → rotate → crop → scale to {final_w}x{final_h}")

    result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)

    if result.returncode != 0:
        print(f"  ERROR: {result.stderr[-500:]}")
        return False

    size = os.path.getsize(output_path) / 1024 / 1024
    print(f"  Output: {size:.1f}MB ✓")
    return True


if __name__ == '__main__':
    input_path = sys.argv[1] if len(sys.argv) > 1 else 'input_reframe.mp4'
    num_copies = int(sys.argv[2]) if len(sys.argv) > 2 else 7
    out_dir = sys.argv[3] if len(sys.argv) > 3 else 'reframed_copies'

    os.makedirs(out_dir, exist_ok=True)

    print(f"Processing {input_path} → {num_copies} reframed copies")

    for i in range(1, num_copies + 1):
        out_path = os.path.join(out_dir, f'copy_{i}.mp4')
        process_copy(input_path, out_path, i, num_copies)

    print(f"\nDone! {num_copies} copies in {out_dir}/")
