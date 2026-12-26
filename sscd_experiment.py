#!/usr/bin/env python3 -I
"""
Test which individual transformations lower SSCD scores the most.
Takes a single frame from the original video, applies various edits,
and measures cosine similarity for each.
"""

import os
import sys
import subprocess
import json
import tempfile
import torch
import torch.nn as nn
import torch.nn.functional as F
import torchvision.models as models
import torchvision.transforms as transforms
from PIL import Image, ImageFilter, ImageEnhance, ImageDraw, ImageFont
import numpy as np

# ─── SSCD Model (same as sscd_compare.py) ─────────────────────────────────────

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


def embed_image(model, img):
    """Get SSCD embedding for a PIL image."""
    transform = transforms.Compose([
        transforms.Resize((288, 288)),
        transforms.ToTensor(),
        transforms.Normalize(mean=[0.485, 0.456, 0.406],
                             std=[0.229, 0.224, 0.225]),
    ])
    tensor = transform(img).unsqueeze(0)
    with torch.no_grad():
        return model(tensor)


def similarity(emb1, emb2):
    return F.cosine_similarity(emb1, emb2).item()


# ─── Transformations to test ──────────────────────────────────────────────────

def crop_5pct(img):
    """Crop 5% from each edge"""
    w, h = img.size
    m = 0.05
    return img.crop((int(w*m), int(h*m), int(w*(1-m)), int(h*(1-m)))).resize((w, h))

def crop_10pct(img):
    """Crop 10% from each edge"""
    w, h = img.size
    m = 0.10
    return img.crop((int(w*m), int(h*m), int(w*(1-m)), int(h*(1-m)))).resize((w, h))

def crop_15pct(img):
    """Crop 15% from each edge"""
    w, h = img.size
    m = 0.15
    return img.crop((int(w*m), int(h*m), int(w*(1-m)), int(h*(1-m)))).resize((w, h))

def crop_20pct(img):
    """Crop 20% from each edge"""
    w, h = img.size
    m = 0.20
    return img.crop((int(w*m), int(h*m), int(w*(1-m)), int(h*(1-m)))).resize((w, h))

def crop_asymmetric(img):
    """Crop asymmetrically — 20% left, 5% right, 15% top, 10% bottom"""
    w, h = img.size
    return img.crop((int(w*0.20), int(h*0.15), int(w*0.95), int(h*0.90))).resize((w, h))

def mirror_horizontal(img):
    """Horizontal mirror"""
    from PIL import ImageOps
    return ImageOps.mirror(img)

def rotate_2deg(img):
    """Rotate 2 degrees with crop"""
    w, h = img.size
    rotated = img.rotate(2, resample=Image.BICUBIC, expand=True)
    # Center crop back to original size
    rw, rh = rotated.size
    left = (rw - w) // 2
    top = (rh - h) // 2
    return rotated.crop((left, top, left + w, top + h))

def rotate_5deg(img):
    """Rotate 5 degrees with crop"""
    w, h = img.size
    rotated = img.rotate(5, resample=Image.BICUBIC, expand=True)
    rw, rh = rotated.size
    left = (rw - w) // 2
    top = (rh - h) // 2
    return rotated.crop((left, top, left + w, top + h))

def rotate_10deg(img):
    """Rotate 10 degrees with crop"""
    w, h = img.size
    rotated = img.rotate(10, resample=Image.BICUBIC, expand=True)
    rw, rh = rotated.size
    left = (rw - w) // 2
    top = (rh - h) // 2
    return rotated.crop((left, top, left + w, top + h))

def color_shift_strong(img):
    """Strong color channel shift"""
    arr = np.array(img).astype(np.float32)
    arr[:,:,0] = np.clip(arr[:,:,0] * 1.15 + 10, 0, 255)  # boost red
    arr[:,:,1] = np.clip(arr[:,:,1] * 0.90 - 5, 0, 255)   # reduce green
    arr[:,:,2] = np.clip(arr[:,:,2] * 1.05 + 5, 0, 255)    # slight blue
    return Image.fromarray(arr.astype(np.uint8))

def brightness_contrast(img):
    """Strong brightness/contrast change"""
    img = ImageEnhance.Brightness(img).enhance(1.2)
    img = ImageEnhance.Contrast(img).enhance(1.3)
    return img

def gaussian_blur(img):
    """Strong gaussian blur"""
    return img.filter(ImageFilter.GaussianBlur(radius=5))

def add_text_overlay(img):
    """Add text overlay across image"""
    img = img.copy()
    draw = ImageDraw.Draw(img)
    w, h = img.size
    # Draw some text across the image
    for y in range(0, h, h//5):
        draw.text((w//4, y), "SAMPLE TEXT", fill=(255, 255, 255, 128))
    return img

def add_border(img):
    """Add colored border (10% of size)"""
    w, h = img.size
    border = int(min(w, h) * 0.10)
    from PIL import ImageOps
    return ImageOps.expand(img, border=border, fill=(20, 20, 20)).resize((w, h))

def add_thick_border(img):
    """Add thick colored border (20% of size)"""
    w, h = img.size
    border = int(min(w, h) * 0.20)
    from PIL import ImageOps
    return ImageOps.expand(img, border=border, fill=(20, 20, 20)).resize((w, h))

def zoom_center_130(img):
    """Zoom into center by 130%"""
    w, h = img.size
    factor = 1.30
    nw, nh = int(w/factor), int(h/factor)
    left = (w - nw) // 2
    top = (h - nh) // 2
    return img.crop((left, top, left+nw, top+nh)).resize((w, h))

def zoom_center_150(img):
    """Zoom into center by 150%"""
    w, h = img.size
    factor = 1.50
    nw, nh = int(w/factor), int(h/factor)
    left = (w - nw) // 2
    top = (h - nh) // 2
    return img.crop((left, top, left+nw, top+nh)).resize((w, h))

def zoom_offcenter(img):
    """Zoom 140% but off-center (top-left quadrant)"""
    w, h = img.size
    factor = 1.40
    nw, nh = int(w/factor), int(h/factor)
    left = int(w * 0.05)
    top = int(h * 0.05)
    return img.crop((left, top, left+nw, top+nh)).resize((w, h))

def perspective_tilt(img):
    """Apply perspective transform (simulate camera angle change)"""
    w, h = img.size
    # Slight perspective warp
    coeffs = [1.05, 0.05, -20, 0.02, 0.98, -10, 0.0001, 0.0002]
    return img.transform((w, h), Image.PERSPECTIVE, coeffs, Image.BICUBIC)

def combo_mirror_crop_color(img):
    """Mirror + 10% crop + color shift"""
    from PIL import ImageOps
    img = ImageOps.mirror(img)
    w, h = img.size
    m = 0.10
    img = img.crop((int(w*m), int(h*m), int(w*(1-m)), int(h*(1-m)))).resize((w, h))
    arr = np.array(img).astype(np.float32)
    arr[:,:,0] = np.clip(arr[:,:,0] * 1.1, 0, 255)
    arr[:,:,1] = np.clip(arr[:,:,1] * 0.95, 0, 255)
    return Image.fromarray(arr.astype(np.uint8))

def combo_zoom_rotate_filter(img):
    """Zoom 125% + rotate 3° + subtle filter"""
    w, h = img.size
    # Zoom
    factor = 1.25
    nw, nh = int(w/factor), int(h/factor)
    left = (w - nw) // 2
    top = (h - nh) // 2
    img = img.crop((left, top, left+nw, top+nh)).resize((w, h))
    # Rotate
    rotated = img.rotate(3, resample=Image.BICUBIC, expand=True)
    rw, rh = rotated.size
    rl = (rw - w) // 2
    rt = (rh - h) // 2
    img = rotated.crop((rl, rt, rl + w, rt + h))
    # Filter
    img = ImageEnhance.Color(img).enhance(0.85)
    return img

def combo_all_aggressive(img):
    """Mirror + zoom 130% off-center + rotate 5° + strong color + border"""
    from PIL import ImageOps
    w, h = img.size
    # Mirror
    img = ImageOps.mirror(img)
    # Zoom off-center
    factor = 1.30
    nw, nh = int(w/factor), int(h/factor)
    left = int(w * 0.1)
    top = int(h * 0.05)
    img = img.crop((left, top, left+nw, top+nh)).resize((w, h))
    # Rotate
    rotated = img.rotate(5, resample=Image.BICUBIC, expand=True)
    rw, rh = rotated.size
    rl = (rw - w) // 2
    rt = (rh - h) // 2
    img = rotated.crop((rl, rt, rl + w, rt + h))
    # Color
    arr = np.array(img).astype(np.float32)
    arr[:,:,0] = np.clip(arr[:,:,0] * 1.12, 0, 255)
    arr[:,:,2] = np.clip(arr[:,:,2] * 0.88, 0, 255)
    img = Image.fromarray(arr.astype(np.uint8))
    # Small border
    border = int(min(w, h) * 0.05)
    img = ImageOps.expand(img, border=border, fill=(10, 10, 10)).resize((w, h))
    return img


# ─── Main ─────────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    video_path = sys.argv[1] if len(sys.argv) > 1 else 'IMG_3002.MOV'

    checkpoint = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              'sscd_disc_mixup.classy.pt')

    print("Loading SSCD model...")
    model = load_sscd_model(checkpoint)

    # Extract a frame from the middle of the video
    print(f"Extracting test frame from {video_path}...")
    probe = subprocess.run(
        ['ffprobe', '-v', 'quiet', '-print_format', 'json', '-show_format', video_path],
        capture_output=True, text=True
    )
    duration = float(json.loads(probe.stdout)['format']['duration'])

    with tempfile.NamedTemporaryFile(suffix='.png') as tmp:
        subprocess.run(
            ['ffmpeg', '-ss', str(duration/2), '-i', video_path,
             '-vframes', '1', '-q:v', '2', tmp.name, '-y'],
            capture_output=True
        )
        original_img = Image.open(tmp.name).convert('RGB')

    print(f"Frame size: {original_img.size}")
    orig_emb = embed_image(model, original_img)

    # Test all transformations
    transforms_to_test = [
        ("Crop 5%", crop_5pct),
        ("Crop 10%", crop_10pct),
        ("Crop 15%", crop_15pct),
        ("Crop 20%", crop_20pct),
        ("Crop asymmetric", crop_asymmetric),
        ("Mirror horizontal", mirror_horizontal),
        ("Rotate 2°", rotate_2deg),
        ("Rotate 5°", rotate_5deg),
        ("Rotate 10°", rotate_10deg),
        ("Color shift (strong)", color_shift_strong),
        ("Brightness/contrast", brightness_contrast),
        ("Gaussian blur r=5", gaussian_blur),
        ("Text overlay", add_text_overlay),
        ("Border 10%", add_border),
        ("Border 20%", add_thick_border),
        ("Zoom center 130%", zoom_center_130),
        ("Zoom center 150%", zoom_center_150),
        ("Zoom off-center 140%", zoom_offcenter),
        ("Perspective tilt", perspective_tilt),
        ("COMBO: mirror+crop+color", combo_mirror_crop_color),
        ("COMBO: zoom+rotate+filter", combo_zoom_rotate_filter),
        ("COMBO: all aggressive", combo_all_aggressive),
    ]

    print(f"\n{'='*60}")
    print(f"SSCD Transformation Impact Test")
    print(f"{'='*60}\n")

    results = []
    for name, fn in transforms_to_test:
        try:
            transformed = fn(original_img.copy())
            emb = embed_image(model, transformed)
            sim = similarity(orig_emb, emb)
            drop = 1.0 - sim
            status = "🟢 CLEAR" if sim < 0.75 else ("🟡 BORDER" if sim < 0.90 else "🔴 FLAG")
            results.append((name, sim, drop, status))
            print(f"  {name:35s}  sim={sim:.4f}  drop={drop:.4f}  {status}")
        except Exception as e:
            print(f"  {name:35s}  ERROR: {e}")

    print(f"\n{'='*60}")
    print(f"Sorted by effectiveness (most drop first):")
    print(f"{'='*60}\n")

    results.sort(key=lambda x: x[1])
    for name, sim, drop, status in results:
        bar = "█" * int(drop * 100)
        print(f"  {name:35s}  sim={sim:.4f}  {status}  {bar}")

    print(f"\n{'='*60}")
    print(f"Target: sim < 0.75 for CLEAR")
    print(f"{'='*60}\n")
