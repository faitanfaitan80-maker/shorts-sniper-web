import os
from google import genai
from dotenv import load_dotenv

# .envから鍵を読み込む
load_dotenv()
api_key = os.environ.get("GEMINI_API_KEY")

if not api_key:
    print("❌ エラー: GEMINI_API_KEYが見つかりません。")
    exit()

print("🤖 AIエンジンを起動中...")
client = genai.Client(api_key=api_key)
prompt = "こんにちは！あなたは今、ShortsSniperという自動動画切り抜きアプリの頭脳として起動しました。意気込みを短く熱く語ってください！"
print(f"👤 あなた: {prompt}\n")

# 無料枠で生き残っている可能性が高いモデルのリスト
candidate_models = [
    "gemini-2.5-flash",                    # 最新の安定版
    "gemini-2.0-flash-lite-preview-02-05", # 2.0の軽量・無料特化版
    "gemini-1.5-flash-latest",             # 1.5の最新エイリアス
    "gemini-1.5-flash-8b",                 # 1.5の超軽量版
]

for model_name in candidate_models:
    print(f"🔄 挑戦中: {model_name} ...")
    try:
        response = client.models.generate_content(
            model=model_name,
            contents=prompt
        )
        print(f"\n🎉 大成功！！使用モデル: {model_name}")
        print(f"✨ AI: {response.text}\n")
        break # 成功したらループを抜ける！
        
    except Exception as e:
        # エラーメッセージが長すぎるので、最初の100文字だけ表示
        error_msg = str(e).replace('\n', ' ')[:100]
        print(f"   ❌ 失敗: {error_msg}...")
else:
    print("\n😱 すべてのモデルで失敗しました...Google側の制限がかかっている可能性があります。")