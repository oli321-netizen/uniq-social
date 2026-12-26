#!/usr/bin/env python3 -I
"""Process 7 unique copies of a video using the same pipeline as UniqSocial."""
import subprocess, json, random, math, os, sys, shutil, time

INPUT = "/home/claude/uniq-social/IMG_3002.MOV"
OUT_DIR = "/home/claude/uniq-social/processed_copies"
NUM_COPIES = 7

os.makedirs(OUT_DIR, exist_ok=True)

def run(cmd, **kw):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True, **kw)
    if r.returncode != 0:
        print(f"STDERR: {r.stderr[:2000]}", file=sys.stderr)
        raise RuntimeError(f"Command failed: {cmd[:200]}")
    return r.stdout

def probe(path):
    out = run(f'ffprobe -v quiet -print_format json -show_format -show_streams "{path}"')
    return json.loads(out)

def rand(lo, hi):
    return random.random() * (hi - lo) + lo

def even(v):
    n = max(2, int(abs(v)))
    return n - (n % 2)

def pick(arr):
    return arr[random.randint(0, len(arr)-1)]

def h264_args(crf, profile="high", preset="fast", gop=None, fps=None):
    parts = [f"-c:v libx264 -pix_fmt yuv420p -profile:v {profile} -preset {preset} -crf {crf}"]
    if gop: parts.append(f"-g {gop}")
    if fps: parts.append(f"-r {int(fps*1000)}/1000")
    return " ".join(parts)

# Probe input
info = probe(INPUT)
dur = float(info["format"]["duration"])
origW, origH, origFps, audioRate = 1080, 1920, 30, 44100
has_audio = False
for s in info.get("streams", []):
    if s["codec_type"] == "video":
        origW = even(int(s["width"]))
        origH = even(int(s["height"]))
        rf = s.get("r_frame_rate", "30/1").split("/")
        origFps = int(rf[0]) / int(rf[1]) if len(rf) == 2 else float(rf[0])
    if s["codec_type"] == "audio":
        has_audio = True
        audioRate = int(s.get("sample_rate", 44100))

media_end = dur
print(f"Input: {origW}x{origH} {origFps}fps {dur:.3f}s audio={has_audio}")

LAVF = ["Lavf60.16.100","Lavf60.3.100","Lavf59.27.100","Lavf60.10.100","Lavf61.1.100"]
IPHONE_MODELS = ["iPhone 14 Pro","iPhone 15 Pro","iPhone 15 Pro Max","iPhone 16 Pro"]
IOS_VER = ["17.6","18.0","18.1","18.2"]

def random_ts(days=7):
    t = time.time() - random.randint(0, days*86400)
    return time.strftime("%Y-%m-%dT%H:%M:%S.000000Z", time.gmtime(t))

def meta_args():
    profiles = ["capcut","snapchat","iphone"]
    p = pick(profiles)
    ct = random_ts()
    base = ["-map_metadata","-1"]
    if p == "capcut":
        lv = pick(LAVF)
        base += ["-metadata",f"creation_time={ct}","-metadata",f"encoder={lv}",
                 "-metadata","comment=Made with CapCut","-metadata","minor_version=512",
                 "-metadata:s:v","handler_name=Core Media Video","-metadata:s:v",f"creation_time={ct}",
                 "-metadata:s:a","handler_name=Core Media Audio","-metadata:s:a",f"creation_time={ct}"]
        return base, "mp42"
    elif p == "iphone":
        m = pick(IPHONE_MODELS); iv = pick(IOS_VER)
        base += ["-metadata",f"creation_time={ct}","-metadata","encoder=Apple",
                 "-metadata",f"com.apple.quicktime.model={m}","-metadata",f"com.apple.quicktime.software={iv}",
                 "-metadata:s:v","handler_name=Core Media Video","-metadata:s:v",f"creation_time={ct}",
                 "-metadata:s:a","handler_name=Core Media Audio","-metadata:s:a",f"creation_time={ct}"]
        return base, "isom"
    else:
        base += ["-metadata",f"creation_time={ct}","-metadata","encoder=Snapchat",
                 "-metadata:s:v","handler_name=VideoHandler","-metadata:s:v",f"creation_time={ct}",
                 "-metadata:s:a","handler_name=SoundHandler","-metadata:s:a",f"creation_time={ct}"]
        return base, "isom"

for copy_idx in range(NUM_COPIES):
    print(f"\n{'='*60}")
    print(f"Processing copy {copy_idx+1}/{NUM_COPIES}")
    print(f"{'='*60}")

    tmp = os.path.join(OUT_DIR, f"tmp_{copy_idx}")
    os.makedirs(tmp, exist_ok=True)

    # Per-copy randomisation for visible edits (multi-copy mode)
    do_mirror = random.random() > 0.5
    do_zoom = True  # always on
    do_slowmo = random.random() > 0.5
    do_filter = random.random() > 0.5
    do_first_hammer = True  # always ON (anti-detection)

    print(f"  mirror={do_mirror} slowmo={do_slowmo} filter={do_filter}")

    # Random parameters — all different per copy
    speed_factor = round(rand(0.985, 1.015), 4)
    brightness = round(rand(-0.03, 0.03), 4)
    contrast = round(rand(0.97, 1.03), 4)
    saturation = round(rand(0.97, 1.03), 4)
    crf = random.randint(20, 23)
    gop_size = random.randint(24, 72)
    hue_rot = round(rand(-3, 3), 2)
    gamma = round(rand(0.98, 1.02), 3)
    crop_ox = random.randint(-12, 12)
    crop_oy = random.randint(-12, 12)

    # Audio
    audio_pitch = round(rand(0.96, 1.04), 4)
    ccm_rr = round(rand(0.99, 1.01), 4)
    ccm_gg = round(rand(0.99, 1.01), 4)
    ccm_bb = round(rand(0.99, 1.01), 4)
    h264_profile = pick(["main", "high"])
    audio_br = pick([96,112,128,144,160,192])
    audio_hp = random.randint(20, 55)
    audio_lp = random.randint(16500, 19000)
    audio_eq_freq = random.randint(800, 4000)
    audio_eq_gain = round(rand(-2.5, 2.5), 1)
    fps_shift = round(rand(-0.15, 0.15), 3)
    noise_seed = random.randint(1, 999999)

    # Resolution shift
    res_sx = random.randint(4,14) * (1 if random.random()>0.5 else -1)
    res_sy = random.randint(4,14) * (1 if random.random()>0.5 else -1)

    # Colour grading
    gr = round(rand(-0.015, 0.015), 4)
    gg = round(rand(-0.015, 0.015), 4)
    gb = round(rand(-0.015, 0.015), 4)
    gs = round(rand(0.985, 1.015), 4)
    gh = round(rand(0.985, 1.015), 4)

    # Spatial shift
    sp_dx = random.randint(4,16) * (1 if random.random()>0.5 else -1)
    sp_dy = random.randint(4,16) * (1 if random.random()>0.5 else -1)

    # Trim
    start_trim = min(round(rand(0.3, 0.7), 3), max(0, media_end - 0.4))
    end_trim = round(rand(0.02, 0.15), 3)
    eff_dur = max(0.2, media_end - start_trim - end_trim)

    # Cuts
    num_cuts = random.randint(3, 7)
    cuts = sorted(set([round(rand(0.4, eff_dur - 0.4), 3) for _ in range(num_cuts)]))

    # Plan segments
    segments = []
    prev = 0
    sliver = 0.02
    for c in cuts:
        if c <= 0.2 or c >= eff_dur - 0.35: continue
        if c - prev < 0.3: continue
        se = c - sliver
        if se > prev + 0.05:
            segments.append((prev, se))
        prev = c
    if eff_dur - prev > 0.01:
        segments.append((prev, eff_dur))
    elif not segments:
        segments.append((0, eff_dur))
    else:
        segments[-1] = (segments[-1][0], eff_dur)

    # Zoom
    zoom_pct = round(rand(1, 7), 2)
    zoom_f = 1 + zoom_pct / 100
    cropW = even(origW / zoom_f)
    cropH = even(origH / zoom_f)
    cropX = max(0, min(origW - cropW, (origW - cropW) // 2 + crop_ox))
    cropY = max(0, min(origH - cropH, (origH - cropH) // 2 + crop_oy))

    # Build video filter
    vf = f"crop={cropW}:{cropH}:{cropX}:{cropY},scale={origW}:{origH}"
    if do_mirror:
        vf += ",hflip"
    vf += f",noise=alls=3:allf=t:all_seed={noise_seed}"
    vf += f",unsharp=3:3:0.3:3:3:0.0"
    vf += f",eq=brightness={brightness}:contrast={contrast}:saturation={saturation}:gamma={gamma}"
    if abs(hue_rot) > 0.01:
        vf += f",hue=h={hue_rot}"
    vf += f",colorchannelmixer=rr={ccm_rr}:gg={ccm_gg}:bb={ccm_bb}"

    # Colour grading
    vf += f",curves=r='0/0 0.25/{0.25+gr*gs:.4f} 0.75/{0.75+gr*gh:.4f} 1/1'"
    vf += f":g='0/0 0.25/{0.25+gg*gs:.4f} 0.75/{0.75+gg*gh:.4f} 1/1'"
    vf += f":b='0/0 0.25/{0.25+gb*gs:.4f} 0.75/{0.75+gb*gh:.4f} 1/1'"

    # Resolution micro-shift
    tmpW = even(origW + res_sx)
    tmpH = even(origH + res_sy)
    vf += f",scale={tmpW}:{tmpH}:flags=lanczos,scale={origW}:{origH}:flags=lanczos"

    # Slow-mo segment
    slowmo_seg = random.randint(0, len(segments)-1) if do_slowmo and len(segments) > 1 else -1

    # Process segments
    seg_files = []
    for si, (seg_start, seg_end) in enumerate(segments):
        seg_path = os.path.join(tmp, f"seg_{si}.mp4")
        src_start = start_trim + seg_start
        src_end = start_trim + seg_end
        is_last = si == len(segments) - 1

        # Source window
        trim_v = f"trim=start={src_start:.3f}" + ("" if is_last else f":end={src_end:.3f}") + ",setpts=PTS-STARTPTS"
        trim_a = f"atrim=start={src_start:.3f}" + ("" if is_last else f":end={src_end:.3f}") + ",asetpts=PTS-STARTPTS"

        seg_speed = speed_factor * (0.9 if si == slowmo_seg else 1.0)
        speed_vf = f",setpts={1/seg_speed:.6f}*PTS" if abs(seg_speed - 1.0) > 0.0001 else ""
        video_filter = f"{trim_v},{vf}{speed_vf},format=yuv420p,setsar=1"

        # Audio filters
        af = [trim_a]
        audio_tempo = seg_speed / audio_pitch
        af.append(f"asetrate={audioRate}*{audio_pitch:.4f}")
        af.append(f"aresample={audioRate}")
        if abs(audio_tempo - 1) > 0.0001:
            af.append(f"atempo={audio_tempo:.4f}")
        af.append(f"highpass=f={audio_hp}")
        af.append(f"lowpass=f={audio_lp}")
        if audio_eq_gain != 0:
            af.append(f"equalizer=f={audio_eq_freq}:t=q:w=1.5:g={audio_eq_gain}")
        af_str = ",".join(af)

        seg_gop = random.randint(24, 72)
        fps_out = origFps + fps_shift

        audio_map = '-map 0:a:0' if has_audio else ''
        af_arg = f'-af "{af_str}"' if has_audio else '-an'

        cmd = (f'ffmpeg -y -i "{INPUT}" -map 0:v:0 {audio_map} '
               f'-vf "{video_filter}" {af_arg} '
               f'{h264_args(crf, h264_profile, "veryfast", seg_gop, fps_out)} '
               f'-c:a aac -b:a {audio_br}k -threads 2 "{seg_path}"')
        run(cmd)
        seg_files.append(seg_path)

    print(f"  {len(seg_files)} segments encoded")

    # Concat segments
    concat_list = os.path.join(tmp, "concat.txt")
    with open(concat_list, "w") as f:
        for sf in seg_files:
            f.write(f"file '{sf}'\n")

    output = os.path.join(tmp, "output.mp4")
    m_args, brand = meta_args()
    m_str = " ".join(f'"{a}"' if " " in a and not a.startswith("-") else a for a in m_args)

    run(f'ffmpeg -y -f concat -safe 0 -i "{concat_list}" '
        f'-c copy -f mp4 -disposition:v default -disposition:a default '
        f'{m_str} -brand isom -movflags +faststart "{output}"')

    print("  Segments concatenated")

    # === MEGA PASS ===
    # Probe concat for audio duration
    concat_info = probe(output)
    concat_has_audio = False
    voice_end = eff_dur
    concat_vid_dur = 0
    for s in concat_info.get("streams", []):
        sd = float(s.get("duration", 0) or 0)
        if s["codec_type"] == "video" and sd > 0:
            concat_vid_dur = sd
        if s["codec_type"] == "audio":
            concat_has_audio = True
            voice_end = max(voice_end, sd)
    fmt_dur = float(concat_info["format"].get("duration", 0) or 0)
    voice_end = max(voice_end, fmt_dur)
    if concat_vid_dur <= 0:
        concat_vid_dur = voice_end

    mega_parts = []

    # Hidden overlay
    ox = random.randint(10, origW-20)
    oy = random.randint(10, origH-20)
    r,g2,b2 = random.randint(0,255), random.randint(0,255), random.randint(0,255)
    mega_parts.append(f"drawbox=x={ox}:y={oy}:w=2:h=2:color=0x{r:02x}{g2:02x}{b2:02x}@0.03:t=fill")

    # Border pad
    pad_amt = random.randint(1, 2)
    pw = even(origW + pad_amt*2)
    ph = even(origH + pad_amt*2)
    mega_parts.append(f"pad={pw}:{ph}:{pad_amt}:{pad_amt}:black,crop={origW}:{origH}:{pad_amt}:{pad_amt}")

    # Spatial displacement
    abs_dx = abs(sp_dx); abs_dy = abs(sp_dy)
    padL = sp_dx if sp_dx > 0 else 0
    padR = abs_dx if sp_dx < 0 else 0
    padT = sp_dy if sp_dy > 0 else 0
    padB = abs_dy if sp_dy < 0 else 0
    ppW = even(origW + abs_dx + (origW + abs_dx) % 2)
    ppH = even(origH + abs_dy + (origH + abs_dy) % 2)
    mega_parts.append(f"pad={ppW}:{ppH}:{padL}:{padT}:black,crop={origW}:{origH}:{padR}:{padB}")

    # First-frame hammer (always ON)
    hb = round(rand(-0.08, 0.08), 4)
    hc = round(rand(0.92, 1.08), 4)
    hs = round(rand(0.90, 1.10), 4)
    hh = random.randint(-12, 12)
    mega_parts.append(f"eq=brightness={hb}:contrast={hc}:saturation={hs}:enable='lt(t,0.12)'")
    mega_parts.append(f"hue=h={hh}:enable='lt(t,0.12)'")

    # Chroma jitter
    mega_parts.append("format=yuv422p")

    # Duration pad
    start_pad_ms = random.randint(10, 80)
    end_pad_ms = random.randint(10, 80)
    hold_sec = max(0, (voice_end - concat_vid_dur) if concat_vid_dur > 0 and voice_end > concat_vid_dur else 0) + end_pad_ms/1000
    if start_pad_ms > 0 or hold_sec > 0.001:
        mega_parts.append(f"tpad=start_duration={start_pad_ms/1000:.3f}:stop_duration={hold_sec:.3f}:start_mode=clone:stop_mode=clone")

    # Subtle filter (random per copy)
    if do_filter:
        fs = pick(["warm","cool","vintage"])
        s = 0.09
        if fs == "warm":
            mega_parts.append(f"colorchannelmixer=rr={1+0.04*s:.4f}:gg={1+0.02*s:.4f}:bb={1-0.03*s:.4f}")
        elif fs == "cool":
            mega_parts.append(f"colorchannelmixer=rr={1-0.03*s:.4f}:gg={1+0.01*s:.4f}:bb={1+0.04*s:.4f}")
        else:
            mega_parts.append(f"colorchannelmixer=rr={1-0.02*s:.4f}:rg={0.02*s:.4f}:gg={1-0.01*s:.4f}:bb={1-0.03*s:.4f}:br={0.01*s:.4f}")

    # Safety scale
    mega_parts.append(f"scale={origW}:{origH}:flags=lanczos")
    mega_parts.append("format=yuv420p")
    mega_parts.append("setsar=1")

    mega_vf = ",".join(mega_parts)
    mega_path = os.path.join(tmp, "output_mega.mp4")

    # Build mega pass
    if concat_has_audio:
        noise_dur = max(voice_end + (start_pad_ms + end_pad_ms)/1000, 0.1)
        # Audio chain with noise
        voice_chain = f"[0:a]apad=whole_dur={voice_end:.3f}[voice];[voice][1:a]amix=inputs=2:duration=first:dropout_transition=0:weights=1 0.01"
        if start_pad_ms > 0 or end_pad_ms > 0:
            voice_chain += f"[mixed];[mixed]adelay={start_pad_ms}|{start_pad_ms},apad=pad_dur={end_pad_ms/1000:.3f}"
        voice_chain += "[aout]"

        fc = f"[0:v]{mega_vf}[vout];{voice_chain}"
        cmd = (f'ffmpeg -y -i "{output}" -f lavfi -t {noise_dur:.3f} -i "anoisesrc=d={noise_dur:.3f}:c=pink:a=0.004" '
               f'-filter_complex "{fc}" -map "[vout]" -map "[aout]" '
               f'{h264_args(crf, preset="fast", fps=30)} -colorspace bt709 -color_trc bt709 -color_primaries bt709 '
               f'-threads 8 -c:a aac -b:a {audio_br}k -f mp4 -brand isom -movflags +faststart "{mega_path}"')
    else:
        cmd = (f'ffmpeg -y -i "{output}" -map 0:v:0 -vf "{mega_vf}" '
               f'{h264_args(crf, preset="fast", fps=30)} -colorspace bt709 -color_trc bt709 -color_primaries bt709 '
               f'-threads 8 -an -f mp4 -brand isom -movflags +faststart "{mega_path}"')

    run(cmd)
    print("  Mega pass done")

    # Keyframe zoom
    final_path = mega_path
    if do_zoom:
        zoomed = os.path.join(tmp, "output_zoom.mp4")
        z_info = probe(mega_path)
        z_dur = float(z_info["format"]["duration"])
        z_audio = any(s["codec_type"]=="audio" for s in z_info.get("streams",[]))

        # Plan 2 punch zooms
        if z_dur > 0.3:
            win_s = z_dur * 0.1
            win_e = z_dur * 0.9
            span = win_e - win_s
            if span > 0.12:
                ease = 0.3
                hmin, hmax = 0.5, min(1.5, max(0.5, (span-0.2)/2 - 0.6))
                hA = hmin + random.random()*(hmax-hmin)
                hB = hmin + random.random()*(hmax-hmin)
                lA = 2*ease + hA
                lB = 2*ease + hB
                gap = min(0.2, span*0.06)
                extra = max(0, span - lA - lB - gap)
                split = random.random()
                between = random.random()
                sA = win_s + extra*split
                sB = sA + lA + gap + extra*(1-split)*between

                def zoom_curve(start, e, hold, peak):
                    return (f"if(lt(t,{start:.4f}),1,"
                            f"if(lt(t,{start:.4f}+{e:.4f}),1+({peak:.4f}-1)*(clip((t-{start:.4f})/{e:.4f},0,1))*(clip((t-{start:.4f})/{e:.4f},0,1))*(3-2*(clip((t-{start:.4f})/{e:.4f},0,1))),"
                            f"if(lt(t,{start:.4f}+{e:.4f}+{hold:.4f}),{peak:.4f},"
                            f"if(lt(t,{start:.4f}+{e:.4f}+{hold:.4f}+{e:.4f}),1+({peak:.4f}-1)*(1-(clip((t-({start:.4f}+{e:.4f}+{hold:.4f}))/{e:.4f},0,1))*(clip((t-({start:.4f}+{e:.4f}+{hold:.4f}))/{e:.4f},0,1))*(3-2*(clip((t-({start:.4f}+{e:.4f}+{hold:.4f}))/{e:.4f},0,1)))),1))))")

                peakA = round(1.08 + random.random()*0.07, 4)
                peakB = round(1.08 + random.random()*0.07, 4)
                oxA = round((random.random()*2-1)*0.22, 4)
                oyA = round((random.random()*2-1)*0.22, 4)
                oxB = round((random.random()*2-1)*0.22, 4)
                oyB = round((random.random()*2-1)*0.22, 4)

                cA = zoom_curve(sA, ease, hA, peakA)
                cB = zoom_curve(sB, ease, hB, peakB)
                zoom_expr = f"max({cA},{cB})"

                sw = f"max({origW},trunc({origW}*({zoom_expr})/2)*2)"
                sh = f"max({origH},trunc({origH}*({zoom_expr})/2)*2)"

                # Write filter to file (too long for command line)
                zoom_filter = f"[0:v]scale=w='{sw}':h='{sh}':eval=frame,crop={origW}:{origH},setsar=1,format=yuv420p[v]"
                graph_file = os.path.join(tmp, "zoom_graph.txt")
                with open(graph_file, "w") as gf:
                    gf.write(zoom_filter)

                a_map = "-map 0:a:0 -c:a copy" if z_audio else "-an"
                run(f'ffmpeg -y -i "{mega_path}" -filter_complex_script "{graph_file}" -map "[v]" {a_map} '
                    f'{h264_args(crf)} -movflags +faststart "{zoomed}"')
                final_path = zoomed
                print(f"  Keyframe zoom applied ({peakA:.3f}x, {peakB:.3f}x)")

    # Clean metadata pass
    cleaned = os.path.join(tmp, "output_clean.mp4")
    fm_args, fb = meta_args()
    fm_str = " ".join(f'"{a}"' if " " in a and not a.startswith("-") else a for a in fm_args)
    run(f'ffmpeg -y -i "{final_path}" -c copy {fm_str} '
        f'-metadata:s:v handler_name="VideoHandler" '
        f'-metadata:s:a handler_name="SoundHandler" '
        f'-brand {fb} -movflags +faststart "{cleaned}"')

    # Copy to output
    out_name = f"IMG_3002_uniq_{copy_idx+1}.mp4"
    out_path = os.path.join(OUT_DIR, out_name)
    shutil.copy2(cleaned, out_path)

    # Cleanup tmp
    shutil.rmtree(tmp, ignore_errors=True)

    sz = os.path.getsize(out_path)
    print(f"  ✓ {out_name} ({sz/1024/1024:.1f} MB)")

print(f"\n{'='*60}")
print(f"All {NUM_COPIES} copies saved to {OUT_DIR}")
print(f"{'='*60}")
