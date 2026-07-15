import os
import sys
import time
import json
import boto3
import tempfile
from google import genai
from dotenv import load_dotenv
from supabase import create_client, Client

sys.path.append(os.path.dirname(os.path.abspath(__file__)))
from render_clip import render_vertical_clip

# ==========================================
# 1. 各種設定の読み込み
# ==========================================
load_dotenv()

supabase_url = os.environ.get("NEXT_PUBLIC_SUPABASE_URL")
supabase_key = os.environ.get("NEXT_PUBLIC_SUPABASE_ANON_KEY")
supabase: Client = create_client(supabase_url, supabase_key)

r2_endpoint = os.environ.get("R2_ENDPOINT")
r2_access_key = os.environ.get("R2_ACCESS_KEY_ID")
r2_secret_key = os.environ.get("R2_SECRET_ACCESS_KEY")
r2_bucket = "shorts-sniper-videos"

s3_client = boto3.client(
    's3', endpoint_url=r2_endpoint,
    aws_access_key_id=r2_access_key, aws_secret_access_key=r2_secret_key
)

gemini_api_key = os.environ.get("GEMINI_API_KEY")
ai_client = genai.Client(api_key=gemini_api_key)
MODEL_ID = "gemini-2.5-flash"

POLL_INTERVAL_SEC = 5   # 何秒ごとに新しい動画を探すか


# ==========================================
# 補助関数
# ==========================================
def set_progress(project_id, text):
    """進捗テキストをDBに書き込む（画面にリアルタイム表示される）"""
    print(f"      … {text}")
    try:
        supabase.table("projects").update({"progress": text}).eq("id", project_id).execute()
    except Exception as e:
        print(f"      ⚠️ 進捗更新に失敗: {e}")


def extract_json(text: str):
    raw = (text or "").strip().replace("```json", "").replace("```", "")
    if "[" in raw and "]" in raw:
        raw = raw[raw.index("["): raw.rindex("]") + 1]
    elif "{" in raw and "}" in raw:
        raw = raw[raw.index("{"): raw.rindex("}") + 1]
    return json.loads(raw)


def transcribe_clip_with_gemini(video_file, start_sec, end_sec):
    prompt = f"""
この動画の {start_sec} 秒から {end_sec} 秒までの区間の音声を、日本語字幕として書き起こしてください。
ルール:
- ショート動画の字幕として読みやすいよう、1行あたり最大14文字程度の短いフレーズで区切る
- 時間は「この区間の先頭（={start_sec}秒の地点）を 0.0 とした相対秒」で表す（小数可）
- 出力は以下のJSON配列のみ。前後の説明やコードブロック記号は一切書かない
[
  {{"start": 0.0, "end": 1.4, "text": "最初の字幕"}},
  {{"start": 1.4, "end": 2.9, "text": "次の字幕"}}
]
"""
    try:
        resp = ai_client.models.generate_content(model=MODEL_ID, contents=[video_file, prompt])
        data = extract_json(resp.text)
        return data if isinstance(data, list) else []
    except Exception as e:
        print(f"      ⚠️ 字幕書き起こしエラー（字幕なしで続行）: {e}")
        return []


# ==========================================
# 1動画分の処理
# ==========================================
def process_project(p):
    project_id = p["id"]
    storage_key = p["storage_key"]
    # ★ 本数はプロジェクトごとの設定を読む（未設定なら3本）
    clip_count = int(p.get("clip_count") or 3)
    clip_count = max(1, min(clip_count, 10))
    # ★ 編集オプション（未設定なら安全側のデフォルト）
    subtitle_on = p.get("subtitle_on", True)
    if subtitle_on is None:
        subtitle_on = True
    layout = p.get("layout") or "blur"

    print(f"\n👉 プロジェクトID: {project_id[:8]}...（{clip_count}本）の処理を開始！")

    try:
        supabase.table("projects").update(
            {"status": "processing", "progress": "準備中..."}
        ).eq("id", project_id).execute()

        # [1] R2からダウンロード
        set_progress(project_id, "☁️ 動画をダウンロード中...")
        local_file_path = f"downloads/{project_id}.mp4"
        os.makedirs("downloads", exist_ok=True)
        s3_client.download_file(r2_bucket, storage_key, local_file_path)

        # [2] Geminiにアップロード＆スキャン
        set_progress(project_id, "🧠 AIに動画を転送中...")
        video_file = ai_client.files.upload(file=local_file_path)

        set_progress(project_id, "⏳ AIが動画をスキャン中...")
        while video_file.state.name == "PROCESSING":
            time.sleep(3)
            video_file = ai_client.files.get(name=video_file.name)
        if video_file.state.name == "FAILED":
            raise Exception("AIでの動画読み込みに失敗しました。")

        # [3] ハイライト抽出（指定本数）
        set_progress(project_id, f"✨ バズるシーンを最大{clip_count}個 分析中...")
        prompt = f"""
あなたはプロのTikTok/Shorts動画編集者です。
アップロードされた動画から、視聴者の興味を最も惹きつける（バズる）ハイライトを最大{clip_count}個 選んでください。
各ハイライトは 15〜60秒 程度の長さにしてください。
必ず以下のJSON配列のみで出力し、その他の文章・コードブロック記号は一切書かないでください。
[
  {{
    "start_sec": 開始秒数(数値),
    "end_sec": 終了秒数(数値),
    "hook_title": "キャッチコピー（日本語）",
    "reason": "なぜバズるのかの理由（日本語）",
    "viral_score": 0〜100の数値
  }}
]
"""
        ai_response = ai_client.models.generate_content(model=MODEL_ID, contents=[video_file, prompt])
        clips = extract_json(ai_response.text)
        if isinstance(clips, dict):
            clips = [clips]
        clips = clips[:clip_count]

        # [4] 各クリップを 字幕 → レンダリング → アップ → DB
        for i, clip_data in enumerate(clips):
            start_s = float(clip_data["start_sec"])
            end_s = float(clip_data["end_sec"])
            title = clip_data.get("hook_title", "")
            set_progress(project_id, f"🎬 クリップ {i + 1}/{len(clips)} を書き出し中…『{title}』")

            # 字幕ONのときだけGeminiで字幕生成（OFFなら呼ばない＝クォータ節約）
            captions = transcribe_clip_with_gemini(video_file, start_s, end_s) if subtitle_on else None

            local_out = os.path.join(tempfile.gettempdir(), f"{project_id}_clip_{i}.mp4")
            render_vertical_clip(
                source_path=local_file_path,
                start_sec=start_s, end_sec=end_s,
                captions=captions, layout=layout, output_path=local_out,
            )

            output_key = f"outputs/{project_id}_clip_{i}.mp4"
            s3_client.upload_file(local_out, r2_bucket, output_key,
                                  ExtraArgs={"ContentType": "video/mp4"})

            supabase.table("clips").insert({
                "project_id": project_id,
                "start_sec": start_s, "end_sec": end_s,
                "hook_title": title,
                "reason": clip_data.get("reason", ""),
                "viral_score": int(clip_data.get("viral_score", 0)),
                "output_key": output_key,
            }).execute()

        supabase.table("projects").update(
            {"status": "completed", "progress": f"✅ {len(clips)}本 完成！"}
        ).eq("id", project_id).execute()
        print(f"   ✅🎉 完了！{len(clips)}本を書き出しました。")

    except Exception as e:
        # 失敗理由を画面にも残す
        print(f"   ❌ エラー: {e}")
        supabase.table("projects").update(
            {"status": "failed", "progress": f"❌ エラー: {e}"}
        ).eq("id", project_id).execute()


# ==========================================
# 2. 常駐ループ（起動して放置でOK。Ctrl+Cで停止）
# ==========================================
print("🤖 ShortsSniper AIワーカー 起動！アップロードを自動で監視します…（停止: Ctrl+C）")
while True:
    try:
        res = supabase.table("projects").select("*").eq("status", "queued").execute()
        pending = res.data or []
        if pending:
            print(f"📦 処理待ち {len(pending)} 件を検出。")
            for p in pending:
                process_project(p)
    except KeyboardInterrupt:
        print("\n👋 監視を停止しました。")
        break
    except Exception as e:
        print(f"⚠️ 監視ループでエラー: {e}")
    time.sleep(POLL_INTERVAL_SEC)
