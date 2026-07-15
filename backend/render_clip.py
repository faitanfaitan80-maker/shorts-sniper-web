"""
render_clip.py  —  レイアウト切替 / 字幕ON-OFF / 音声確実出力 対応版
"""

import os
import subprocess
import tempfile


ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Pop,Yu Gothic UI,76,&H00FFFFFF,&H00000000,&H80000000,1,0,1,6,3,2,80,80,270,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def _fmt_time(seconds: float) -> str:
    if seconds < 0:
        seconds = 0.0
    h = int(seconds // 3600)
    m = int((seconds % 3600) // 60)
    s = int(seconds % 60)
    cs = int(round((seconds - int(seconds)) * 100))
    if cs >= 100:
        cs = 0
        s += 1
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def _probe_duration(path, ffprobe_bin="ffprobe"):
    try:
        out = subprocess.run(
            [ffprobe_bin, "-v", "error", "-show_entries", "format=duration",
             "-of", "default=noprint_wrappers=1:nokey=1", path],
            capture_output=True, text=True,
        )
        return float(out.stdout.strip())
    except Exception:
        return None


def _wrap(text: str, n: int) -> str:
    if len(text) <= n:
        return text
    parts = [text[i:i + n] for i in range(0, len(text), n)]
    return "\\N".join(parts)


def _prep_captions(captions, clip_duration, max_chars=14):
    out = []
    for c in captions:
        try:
            s = float(c.get("start"))
            e = float(c.get("end"))
        except (TypeError, ValueError):
            continue
        s = max(0.0, s)
        e = min(clip_duration, max(s + 0.3, e))
        if s >= clip_duration:
            continue
        text = str(c.get("text", c.get("word", ""))).strip()
        if not text:
            continue
        out.append((s, e, _wrap(text, max_chars)))
    return out


def _token_of(word: dict) -> str:
    return str(word.get("word", word.get("text", ""))).strip()


def _build_chunks(words, start_sec, end_sec, max_chars=16):
    chunks = []
    cur_text = ""
    cur_start = None
    cur_end = None
    for w in words:
        try:
            w_start = float(w.get("start"))
            w_end = float(w.get("end"))
        except (TypeError, ValueError):
            continue
        if w_end <= start_sec or w_start >= end_sec:
            continue
        token = _token_of(w)
        if not token:
            continue
        rel_start = max(0.0, w_start - start_sec)
        rel_end = max(rel_start, w_end - start_sec)
        if cur_start is None:
            cur_start = rel_start
        candidate = cur_text + token
        if len(candidate) > max_chars and cur_text:
            chunks.append((cur_start, cur_end, cur_text))
            cur_text = token
            cur_start = rel_start
            cur_end = rel_end
        else:
            cur_text = candidate
            cur_end = rel_end
    if cur_text and cur_start is not None:
        chunks.append((cur_start, cur_end, cur_text))
    return chunks


def _build_ass(chunks) -> str:
    lines = [ASS_HEADER]
    for start, end, text in chunks:
        safe = text.replace("\n", " ").replace("{", "").replace("}", "")
        lines.append(f"Dialogue: 0,{_fmt_time(start)},{_fmt_time(end)},Pop,,0,0,0,,{safe}")
    return "\n".join(lines)


def render_vertical_clip(
    source_path: str,
    start_sec: float,
    end_sec: float,
    words: list = None,
    captions: list = None,
    output_path: str = None,
    layout: str = "blur",     # "blur" | "crop"
    ffmpeg_bin: str = "ffmpeg",
) -> str:
    start_sec = float(start_sec)
    end_sec = float(end_sec)
    source_path = os.path.abspath(source_path)
    output_path = os.path.abspath(output_path)

    # 実尺で範囲をクランプ
    real_dur = _probe_duration(source_path)
    if real_dur and real_dur > 0:
        length = max(1.0, end_sec - start_sec)
        if start_sec >= real_dur:
            start_sec = max(0.0, real_dur - length)
        end_sec = min(real_dur, start_sec + length)
        if end_sec - start_sec < 1.0:
            start_sec = max(0.0, end_sec - 1.0)
    duration = max(0.5, end_sec - start_sec)

    # 字幕チャンク
    if captions:
        chunks = _prep_captions(captions, duration)
    elif words:
        chunks = _build_chunks(words, start_sec, end_sec)
    else:
        chunks = []
    has_subs = len(chunks) > 0

    work_dir = tempfile.mkdtemp(prefix="clip_")
    if has_subs:
        with open(os.path.join(work_dir, "subs.ass"), "w", encoding="utf-8") as f:
            f.write(_build_ass(chunks))

    # レイアウトごとの映像フィルタ
    if layout == "crop":
        base = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"
    else:  # blur（デフォルト）
        base = (
            "split[a][b];"
            "[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=20[bg];"
            "[b]scale=1080:1920:force_original_aspect_ratio=decrease[fg];"
            "[bg][fg]overlay=(W-w)/2:(H-h)/2"
        )
    vf = base + (",subtitles=subs.ass" if has_subs else "")

    cmd = [
        ffmpeg_bin, "-y",
        "-i", source_path,
        "-ss", str(start_sec), "-t", str(duration),  # 出力側シーク（音ズレ・冒頭無音を防ぐ）
        "-map", "0:v:0", "-map", "0:a:0?",            # 映像＋（あれば）音声を明示的に通す
        "-vf", vf,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-ar", "44100", "-ac", "2",  # ★ 音声を確実に再エンコード（この行が欠けていた）
        "-movflags", "+faststart",
        output_path,
    ]

    proc = subprocess.run(
        cmd, cwd=work_dir,
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    )
    if proc.returncode != 0:
        raise RuntimeError("FFmpeg レンダリング失敗:\n" + (proc.stderr or "")[-2000:])

    if not os.path.exists(output_path) or os.path.getsize(output_path) < 10000:
        raise RuntimeError(
            f"書き出し結果が空でした（尺={real_dur}秒 / 開始={start_sec}・終了={end_sec}秒）。"
        )

    return output_path

