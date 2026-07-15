import { NextResponse } from 'next/server';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const s3 = new S3Client({
  endpoint: process.env.R2_ENDPOINT || "https://0411e9a06ab35497f4d28efd6024ac2d.r2.cloudflarestorage.com",
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
  },
  region: 'auto',
});

export async function POST(request: Request) {
  try {
    const { filename } = await request.json();
    const key = `uploads/${Date.now()}-${filename.replace(/[^a-zA-Z0-9.]/g, '_')}`;
    
    const command = new PutObjectCommand({
      Bucket: 'shorts-sniper-videos',
      Key: key,
      ContentType: 'video/mp4',
    });

    const url = await getSignedUrl(s3, command, { expiresIn: 3600 });
    return NextResponse.json({ url, key });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ error: 'URLの発行に失敗しました' }, { status: 500 });
  }
}