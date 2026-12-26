#!/usr/bin/env python3 -I
"""
Test realistic ffmpeg-achievable combos that look acceptable but score below 0.75.
Focus on what we can actually ship without making the video look bad.
"""

import os, sys, subprocess, json, tempfile
import torch, torch.nn as nn, torch.nn.functional as F
import torchvision.models as models, torchvision.transforms as transforms
from PIL import Image, ImageEnhance, ImageOps
import numpy as np

class SSCDModel(nn.Module):
    def __init__(self, embed_dim=512):
        super().__init__()
        self.backbone = models.resnet50(weights=None)
        self.backbone.fc = nn.Identity()
        self.projector = nn.Linear(2048, embed_dim)
    def forward(self, x):
        features = self.backbone(x)
        return F.normalize(self.projector(features), dim=1)

def load_sscd_model(cp):
    sd = torch.load(cp, map_location='cpu', weights_only=False)
    ms = {}
    for k, v in sd.items():
        n = k
        n = n.replace('backbone.initial_block._module.0', 'conv1')
        n = n.replace('backbone.initial_block._module.1', 'bn1')
        for b in range(4):
            p = f'backbone.blocks.{b}.block{b}-'
            if p in n:
                r = n[len(p):]; si = r.split('.')[0]; rm = '.'.join(r.split('.')[1:])
                n = f'layer{b+1}.{si}.{rm}'; break
        n = n.replace('convolutional_block.0','conv1').replace('convolutional_block.1','bn1')
        n = n.replace('convolutional_block.3','conv2').replace('convolutional_block.4','bn2')
        n = n.replace('convolutional_block.6','conv3').replace('.bn.','.bn3.')
        if n.startswith('embeddings.1.'): ms[n.replace('embeddings.1.','projector.')] = v
        else: ms[f'backbone.{n}'] = v
    m = SSCDModel(512); m.load_state_dict(ms, strict=True); m.eval(); return m

def embed(model, img):
    t = transforms.Compose([transforms.Resize((288,288)), transforms.ToTensor(),
        transforms.Normalize([0.485,0.456,0.406],[0.229,0.224,0.225])])
    with torch.no_grad(): return model(t(img).unsqueeze(0))

def sim(e1, e2): return F.cosine_similarity(e1, e2).item()

# ─── Realistic combos that could ship ─────────────────────────────────────────

def strategy_current(img):
    """What we do now: color shift + noise + recompress (simulated)"""
    arr = np.array(img).astype(np.float32)
    arr[:,:,0] = np.clip(arr[:,:,0] * 1.03 + 2, 0, 255)  # subtle color
    arr[:,:,1] = np.clip(arr[:,:,1] * 0.98, 0, 255)
    # Add noise
    noise = np.random.normal(0, 3, arr.shape)
    arr = np.clip(arr + noise, 0, 255)
    return Image.fromarray(arr.astype(np.uint8))

def strategy_crop8_zoom(img):
    """Random crop 8% + zoom back — barely visible on phone"""
    w, h = img.size
    # Random crop offsets (not centered)
    l = int(w * np.random.uniform(0.03, 0.12))
    t = int(h * np.random.uniform(0.03, 0.12))
    r = int(w * np.random.uniform(0.88, 0.97))
    b = int(h * np.random.uniform(0.88, 0.97))
    return img.crop((l, t, r, b)).resize((w, h), Image.LANCZOS)

def strategy_crop10_rotate2(img):
    """Crop 10% + rotate 2° — subtle but structural"""
    w, h = img.size
    # Crop
    m = 0.10
    l = int(w * np.random.uniform(0.02, m))
    t = int(h * np.random.uniform(0.02, m))
    img = img.crop((l, t, l + int(w*(1-m)), t + int(h*(1-m)))).resize((w, h), Image.LANCZOS)
    # Rotate
    angle = np.random.uniform(1.5, 3.0)
    rotated = img.rotate(angle, resample=Image.BICUBIC, expand=True)
    rw, rh = rotated.size
    return rotated.crop(((rw-w)//2, (rh-h)//2, (rw-w)//2+w, (rh-h)//2+h))

def strategy_zoom115_pan(img):
    """Zoom 115% with random pan direction"""
    w, h = img.size
    factor = 1.15
    nw, nh = int(w/factor), int(h/factor)
    # Random pan
    max_x = w - nw
    max_y = h - nh
    left = int(np.random.uniform(0, max_x))
    top = int(np.random.uniform(0, max_y))
    return img.crop((left, top, left+nw, top+nh)).resize((w, h), Image.LANCZOS)

def strategy_zoom120_pan(img):
    """Zoom 120% with random pan direction"""
    w, h = img.size
    factor = 1.20
    nw, nh = int(w/factor), int(h/factor)
    max_x = w - nw
    max_y = h - nh
    left = int(np.random.uniform(0, max_x))
    top = int(np.random.uniform(0, max_y))
    return img.crop((left, top, left+nw, top+nh)).resize((w, h), Image.LANCZOS)

def strategy_zoom125_color_rotate(img):
    """Zoom 125% + subtle color + rotate 2°"""
    w, h = img.size
    # Zoom
    factor = 1.25
    nw, nh = int(w/factor), int(h/factor)
    left = int(np.random.uniform(0, w - nw))
    top = int(np.random.uniform(0, h - nh))
    img = img.crop((left, top, left+nw, top+nh)).resize((w, h), Image.LANCZOS)
    # Color
    img = ImageEnhance.Color(img).enhance(np.random.uniform(0.85, 0.95))
    # Rotate
    angle = np.random.uniform(1.0, 2.5)
    rotated = img.rotate(angle, resample=Image.BICUBIC, expand=True)
    rw, rh = rotated.size
    return rotated.crop(((rw-w)//2, (rh-h)//2, (rw-w)//2+w, (rh-h)//2+h))

def strategy_perspective_zoom(img):
    """Slight perspective + zoom 115%"""
    w, h = img.size
    # Perspective
    dx = np.random.uniform(0.01, 0.03)
    dy = np.random.uniform(0.005, 0.02)
    coeffs = [1+dx, dy, -w*dx/2, dx/2, 1+dy, -h*dy/2, dx/w*0.5, dy/h*0.5]
    img = img.transform((w, h), Image.PERSPECTIVE, coeffs, Image.BICUBIC)
    # Zoom
    factor = 1.15
    nw, nh = int(w/factor), int(h/factor)
    left = (w - nw) // 2
    top = (h - nh) // 2
    return img.crop((left, top, left+nw, top+nh)).resize((w, h), Image.LANCZOS)

def strategy_shipable_aggressive(img):
    """The most aggressive we can ship: zoom 120% random pan + rotate 2° + color 90%"""
    w, h = img.size
    # Zoom with random pan
    factor = 1.20
    nw, nh = int(w/factor), int(h/factor)
    left = int(np.random.uniform(0, w - nw))
    top = int(np.random.uniform(0, h - nh))
    img = img.crop((left, top, left+nw, top+nh)).resize((w, h), Image.LANCZOS)
    # Rotate
    angle = np.random.uniform(1.5, 2.5) * np.random.choice([-1, 1])
    rotated = img.rotate(angle, resample=Image.BICUBIC, expand=True)
    rw, rh = rotated.size
    img = rotated.crop(((rw-w)//2, (rh-h)//2, (rw-w)//2+w, (rh-h)//2+h))
    # Desaturate slightly
    img = ImageEnhance.Color(img).enhance(np.random.uniform(0.88, 0.95))
    return img


if __name__ == '__main__':
    video_path = sys.argv[1] if len(sys.argv) > 1 else 'IMG_3002.MOV'
    cp = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sscd_disc_mixup.classy.pt')

    print("Loading SSCD model...")
    model = load_sscd_model(cp)

    # Extract 5 frames at different timestamps
    probe = subprocess.run(['ffprobe','-v','quiet','-print_format','json','-show_format',video_path],
                          capture_output=True, text=True)
    duration = float(json.loads(probe.stdout)['format']['duration'])

    test_times = [duration*0.2, duration*0.4, duration*0.5, duration*0.6, duration*0.8]
    orig_frames = []

    with tempfile.TemporaryDirectory() as tmpdir:
        for i, ts in enumerate(test_times):
            fp = os.path.join(tmpdir, f'f{i}.png')
            subprocess.run(['ffmpeg','-ss',str(ts),'-i',video_path,'-vframes','1','-q:v','2',fp,'-y'],
                          capture_output=True)
            orig_frames.append(Image.open(fp).convert('RGB'))

    print(f"Extracted {len(orig_frames)} test frames\n")

    strategies = [
        ("Current approach (color+noise)", strategy_current),
        ("Crop 8% random", strategy_crop8_zoom),
        ("Crop 10% + rotate 2°", strategy_crop10_rotate2),
        ("Zoom 115% + random pan", strategy_zoom115_pan),
        ("Zoom 120% + random pan", strategy_zoom120_pan),
        ("Zoom 125% + color + rotate", strategy_zoom125_color_rotate),
        ("Perspective + zoom 115%", strategy_perspective_zoom),
        ("SHIPPABLE: zoom120+rot2+color", strategy_shipable_aggressive),
    ]

    print(f"{'Strategy':45s} {'Mean':>8s} {'Min':>8s} {'Max':>8s} {'Verdict'}")
    print("─" * 85)

    for name, fn in strategies:
        sims_all = []
        for frame in orig_frames:
            orig_emb = embed(model, frame)
            # Run 3 times per frame (randomized transforms)
            for _ in range(3):
                transformed = fn(frame.copy())
                t_emb = embed(model, transformed)
                sims_all.append(sim(orig_emb, t_emb))

        mean_s = np.mean(sims_all)
        min_s = np.min(sims_all)
        max_s = np.max(sims_all)

        if mean_s < 0.75:
            verdict = "🟢 CLEAR"
        elif mean_s < 0.85:
            verdict = "🟡 BORDER"
        else:
            verdict = "🔴 FLAG"

        print(f"  {name:43s} {mean_s:8.4f} {min_s:8.4f} {max_s:8.4f} {verdict}")

    print(f"\n{'='*85}")
    print("Target: mean < 0.75 across frames = CLEAR of detection")
    print(f"{'='*85}")
