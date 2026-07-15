import { NextResponse } from 'next/server'
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3'

// すでにアップロード機能（/api/upload）で使っているR2の接続設定をそのまま利用します
const s3 = new S3Client({
  endpoint: process.env.R2_ENDPOINT || "https://0411e9a06ab35497f4d28efd6024ac2d.r2.cloudflarestorage.com",
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
  },
  region: 'auto',
})

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const key = searchParams.get('key')

  if (!key) {
    return NextResponse.json({ error: 'Missing key' }, { status: 400 })
  }

  try {
    const command = new GetObjectCommand({
      Bucket: 'shorts-sniper-videos',
      Key: key,
    })

    // R2の倉庫から直接動画データを安全に取ってくる
    const item = await s3.send(command)
    
    // 取ってきた動画データをそのままブラウザに中継して流す（ストリーミング）
    return new Response(item.Body as ReadableStream, {
      headers: {
        'Content-Type': item.ContentType || 'video/mp4',
        'Accept-Ranges': 'bytes', // ★これが重要！AIが指定した「◯秒〜◯秒」のピンポイント再生を可能にする設定です
      },
    })
  } catch (error: any) {
    console.error('動画中継エラー:', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}