
'use client'

import { useState, useRef, useEffect } from 'react'
import { createClient } from '../utils/supabase/client'
import { useRouter } from 'next/navigation'

interface Clip { id: string; start_sec: number; end_sec: number; hook_title: string; reason: string; viral_score: number; output_key?: string; }
interface Project { id: string; title: string; status: string; created_at: string; storage_key: string; progress?: string; clip_count?: number; clips?: Clip[]; }

// ★ Cloudflareの直接URL
const R2_PUBLIC_URL = "https://pub-e0e4678baf41435b90c4ab672d1002ec.r2.dev"

// スコアの熱量に応じた色（低=クール / 高=ホット）
function heat(score: number) {
  if (score >= 85) return { ring: '#FF4D6D', text: '#FF6B85', glow: 'rgba(255,77,109,.55)', label: 'HOT' }
  if (score >= 70) return { ring: '#FF9F45', text: '#FFB86B', glow: 'rgba(255,159,69,.45)', label: 'GOOD' }
  if (score >= 50) return { ring: '#2DD4E8', text: '#5FE0EF', glow: 'rgba(45,212,232,.35)', label: 'FAIR' }
  return { ring: '#5A6B82', text: '#8A94A6', glow: 'rgba(90,107,130,.25)', label: 'LOW' }
}

// 照準リング型のスコアゲージ
function ScoreGauge({ score }: { score: number }) {
  const s = Math.max(0, Math.min(100, score || 0))
  const r = 26, c = 2 * Math.PI * r
  const h = heat(s)
  return (
    <div className="relative shrink-0" style={{ width: 64, height: 64 }}>
      <svg width="64" height="64" viewBox="0 0 64 64" className="-rotate-90">
        <circle cx="32" cy="32" r={r} fill="none" stroke="#1B2433" strokeWidth="5" />
        <circle cx="32" cy="32" r={r} fill="none" stroke={h.ring} strokeWidth="5" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - s / 100)}
          style={{ filter: `drop-shadow(0 0 6px ${h.glow})`, transition: 'stroke-dashoffset .8s ease' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="font-mono font-bold leading-none" style={{ color: h.text, fontSize: 20 }}>{s}</span>
        <span className="font-mono tracking-widest" style={{ color: h.text, fontSize: 8, opacity: .8 }}>{h.label}</span>
      </div>
    </div>
  )
}

export default function DashboardPage() {
  const [isUploading, setIsUploading] = useState(false)
  const [message, setMessage] = useState('')
  const [projects, setProjects] = useState<Project[]>([])
  const [clipCount, setClipCount] = useState(3)
  const [subtitleOn, setSubtitleOn] = useState(true)
  
  // ★ 変更点：layout を template に変更
  const [template, setTemplate] = useState<'simple' | 'kirinuki' | 'impact'>('simple')
  
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const supabase = createClient()
  const router = useRouter()

  useEffect(() => { fetchProjects() }, [])

  // 処理中がある間だけ4秒ごとに自動更新
  useEffect(() => {
    const hasActive = projects.some(p => p.status === 'queued' || p.status === 'processing')
    if (!hasActive) return
    const id = setInterval(fetchProjects, 4000)
    return () => clearInterval(id)
  }, [projects])

  const fetchProjects = async () => {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return
    const { data } = await supabase.from('projects').select('*, clips(*)').eq('user_id', user.id).order('created_at', { ascending: false })
    if (data) setProjects(data)
  }

  const downloadClip = async (key: string, filename: string) => {
    try {
      const res = await fetch(`${R2_PUBLIC_URL}/${key}`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = filename; a.click()
      URL.revokeObjectURL(url)
    } catch {
      window.open(`${R2_PUBLIC_URL}/${key}`, '_blank')
    }
  }

  const copyTitle = async (clip: Clip) => {
    try {
      await navigator.clipboard.writeText(clip.hook_title)
      setCopiedId(clip.id)
      setTimeout(() => setCopiedId(null), 1500)
    } catch { /* noop */ }
  }

  const handleSignOut = async () => { await supabase.auth.signOut(); router.push('/login') }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (file) uploadVideo(file)
  }

  const uploadVideo = async (file: File) => {
    setIsUploading(true); setMessage('準備中...')
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('ログインしていません')

      const apiRes = await fetch('/api/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, contentType: file.type })
      })
      const { url, key } = await apiRes.json()
      if (!url) throw new Error('URLの発行に失敗しました')

      setMessage('動画をアップロード中...')
      const uploadRes = await fetch(url, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file })
      if (!uploadRes.ok) throw new Error('R2へのアップロードに失敗しました')

      setMessage('保存中...')
      const { error: dbError } = await supabase.from('projects').insert({
        user_id: user.id, title: file.name, source_type: 'upload',
        storage_key: key, status: 'queued', clip_count: clipCount,
        subtitle_on: subtitleOn, template: template // ★ 変更点：template を保存
      })
      if (dbError) throw dbError

      setMessage('アップロード完了。狙撃を開始します。'); fetchProjects()
    } catch (err: any) { setMessage(`エラー: ${err.message}`) } finally { setIsUploading(false) }
  }

  const deleteProject = async (id: string) => {
    if (!confirm('削除しますか？')) return
    await supabase.from('projects').delete().eq('id', id)
    setProjects(prev => prev.filter(p => p.id !== id))
  }

  const retryProject = async (id: string) => {
    await supabase.from('clips').delete().eq('project_id', id)
    await supabase.from('projects').update({ status: 'queued', progress: '再処理待ち...' }).eq('id', id)
    fetchProjects()
  }

  const statusBadge = (status: string) => {
    if (status === 'completed') return { text: '完了', cls: 'text-[#5FE0EF] border-[#2DD4E8]/40 bg-[#2DD4E8]/10' }
    if (status === 'failed') return { text: '失敗', cls: 'text-[#FF6B85] border-[#FF4D6D]/40 bg-[#FF4D6D]/10' }
    if (status === 'processing') return { text: 'スキャン中', cls: 'text-[#FFB86B] border-[#FF9F45]/40 bg-[#FF9F45]/10' }
    return { text: '待機中', cls: 'text-[#8A94A6] border-[#2A3547] bg-[#161E2B]' }
  }

  const pill = (active: boolean) =>
    `px-4 py-2 sm:py-1.5 rounded-lg text-sm font-semibold transition border outline-none focus-visible:ring-2 focus-visible:ring-[#2DD4E8]/60 ${active
      ? 'bg-[#2DD4E8] border-[#2DD4E8] text-[#04121a] shadow-[0_0_22px_-6px_rgba(45,212,232,.7)]'
      : 'bg-transparent border-[#212B3A] text-[#8A94A6] hover:text-[#E6EBF2] hover:border-[#3A4759]'}`

  // サマリー
  const totalVideos = projects.length
  const totalClips = projects.reduce((n, p) => n + (p.clips?.length || 0), 0)
  const allScores = projects.flatMap(p => (p.clips || []).map(c => c.viral_score))
  const avgScore = allScores.length ? Math.round(allScores.reduce((a, b) => a + b, 0) / allScores.length) : null

  const Reticle = ({ size = 20, color = '#2DD4E8' }: { size?: number; color?: string }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round">
      <circle cx="12" cy="12" r="8" opacity=".9" />
      <line x1="12" y1="1.5" x2="12" y2="5" /><line x1="12" y1="19" x2="12" y2="22.5" />
      <line x1="1.5" y1="12" x2="5" y2="12" /><line x1="19" y1="12" x2="22.5" y2="12" />
      <circle cx="12" cy="12" r="1.6" fill={color} stroke="none" />
    </svg>
  )

  return (
    <div className="min-h-screen text-[#E6EBF2]" style={{ background: 'radial-gradient(1200px 500px at 50% -10%, #101826 0%, #090C12 55%)' }}>
      <style>{`
        @keyframes ss-scan { 0%{transform:translateY(-120%)} 100%{transform:translateY(2600%)} }
        @keyframes ss-fade { from{opacity:0; transform:translateY(8px)} to{opacity:1; transform:none} }
        .ss-fade{ animation: ss-fade .4s ease both; }
        @media (prefers-reduced-motion: reduce){ .ss-fade, .ss-scan{ animation:none !important } }
      `}</style>

      {/* ヘッダー */}
      <header className="sticky top-0 z-20 backdrop-blur-md bg-[#090C12]/70 border-b border-[#1A2331]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Reticle size={22} />
            <span className="font-bold tracking-tight text-lg">Shorts<span className="text-[#2DD4E8]">Sniper</span></span>
            <span className="ml-2 hidden sm:inline-block font-mono text-[10px] tracking-widest text-[#4A5568] border border-[#212B3A] rounded px-1.5 py-0.5">SCOPE</span>
          </div>
          <button onClick={handleSignOut} className="text-sm text-[#8A94A6] hover:text-[#E6EBF2] border border-[#212B3A] hover:border-[#3A4759] px-3 sm:px-4 py-1.5 rounded-lg transition">ログアウト</button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-10 space-y-8 sm:space-y-10">

        {/* コントロールパネル */}
        <section className="rounded-2xl border border-[#1E2838] bg-[#0F1520]/80 p-4 sm:p-6 md:p-8">
          <div className="font-mono text-[11px] tracking-[0.25em] text-[#5A6B82] mb-4 sm:mb-5">ターゲット設定</div>

          <div className="grid gap-4 mb-5 sm:mb-6">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-sm text-[#8A94A6] w-full sm:w-28 shrink-0">生成する本数</span>
              {[1, 3, 5].map(n => (
                <button key={n} onClick={() => setClipCount(n)} className={pill(clipCount === n)}>{n}本</button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-sm text-[#8A94A6] w-full sm:w-28 shrink-0">字幕</span>
              {[{ v: true, l: 'つける' }, { v: false, l: 'なし' }].map(o => (
                <button key={o.l} onClick={() => setSubtitleOn(o.v)} className={pill(subtitleOn === o.v)}>{o.l}</button>
              ))}
            </div>
            
            {/* ★ 変更点：レイアウトからテンプレートに差し替え */}
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="text-sm text-[#8A94A6] w-full sm:w-28 shrink-0">テンプレート</span>
              {[
                { v: 'simple', l: 'シンプル (ぼかし+白文字)' },
                { v: 'kirinuki', l: '切り抜き風 (上部タイトル+黄太字)' },
                { v: 'impact', l: 'インパクト (クロップ+特大文字)' }
              ].map(o => (
                <button key={o.v} onClick={() => setTemplate(o.v as any)} className={pill(template === o.v)}>{o.l}</button>
              ))}
            </div>
          </div>

          {/* ドロップゾーン（照準スコープ） */}
          <div
            onClick={() => !isUploading && fileInputRef.current?.click()}
            className={`group relative rounded-xl bg-[#0B111B] border border-dashed border-[#243043] p-8 sm:p-12 text-center cursor-pointer transition ${isUploading ? 'opacity-60' : 'hover:border-[#2DD4E8]/50 hover:bg-[#0C131F]'}`}
          >
            {['top-3 left-3 border-t-2 border-l-2', 'top-3 right-3 border-t-2 border-r-2', 'bottom-3 left-3 border-b-2 border-l-2', 'bottom-3 right-3 border-b-2 border-r-2'].map((pos, i) => (
              <span key={i} className={`absolute w-5 h-5 border-[#2DD4E8]/40 group-hover:border-[#2DD4E8] transition ${pos}`} />
            ))}
            <div className="flex justify-center mb-4"><Reticle size={40} color={isUploading ? '#FFB86B' : '#2DD4E8'} /></div>
            <h3 className="text-base sm:text-lg font-bold mb-1">{isUploading ? '処理中…' : '動画をアップロードして狙撃'}</h3>
            <p className="text-xs sm:text-sm text-[#7E8AA0]">
              タップしてファイルを選択（{subtitleOn ? '字幕あり' : '字幕なし'}・{template === 'simple' ? 'シンプル' : template === 'kirinuki' ? '切り抜き風' : 'インパクト'}で{clipCount}本）
            </p>
            <input type="file" accept="video/*" className="hidden" ref={fileInputRef} onChange={handleFileChange} />
            {message && <p className="mt-4 font-mono text-xs sm:text-sm text-[#5FE0EF] break-words">{message}</p>}
          </div>
        </section>

        {/* サマリー */}
        {totalVideos > 0 && (
          <section className="grid grid-cols-3 gap-3 sm:gap-4">
            {[
              { k: '動画', v: totalVideos, u: '本' },
              { k: '生成クリップ', v: totalClips, u: '本' },
              { k: '平均バズ度', v: avgScore ?? '—', u: avgScore !== null ? '点' : '' },
            ].map((s) => (
              <div key={s.k} className="rounded-xl border border-[#1E2838] bg-[#0F1520]/60 px-3 py-3 sm:px-5 sm:py-4">
                <div className="font-mono text-[10px] tracking-[0.2em] text-[#5A6B82] mb-1 truncate">{s.k}</div>
                <div className="font-mono font-bold text-xl sm:text-2xl tabular-nums">{s.v}<span className="text-xs sm:text-sm text-[#5A6B82] ml-1 font-normal">{s.u}</span></div>
              </div>
            ))}
          </section>
        )}

        {/* プロジェクト一覧 */}
        <section>
          <div className="flex items-center gap-3 mb-5 sm:mb-6">
            <h2 className="font-mono text-[11px] tracking-[0.25em] text-[#5A6B82]">狙撃記録</h2>
            <div className="h-px flex-1 bg-[#1A2331]" />
          </div>

          {totalVideos === 0 ? (
            <div className="rounded-2xl border border-[#1E2838] bg-[#0F1520]/40 py-14 sm:py-20 text-center ss-fade">
              <div className="flex justify-center mb-4 opacity-60"><Reticle size={48} color="#3A4759" /></div>
              <p className="text-[#8A94A6]">まだ標的がありません。</p>
              <p className="text-sm text-[#5A6B82] mt-1 px-6">長尺の動画をアップロードすると、バズる瞬間を狙い撃ちします。</p>
            </div>
          ) : (
            <div className="space-y-4 sm:space-y-5">
              {projects.map((p) => {
                const badge = statusBadge(p.status)
                const active = p.status === 'queued' || p.status === 'processing'
                return (
                  <div key={p.id} className="relative overflow-hidden rounded-2xl border border-[#1E2838] bg-[#0F1520]/70 p-4 sm:p-6 ss-fade">
                    {active && (
                      <div className="pointer-events-none absolute inset-x-0 top-0 h-full overflow-hidden">
                        <div style={{ height: 2, background: 'linear-gradient(90deg,transparent,#2DD4E8,transparent)', animation: 'ss-scan 2.4s linear infinite', boxShadow: '0 0 12px rgba(45,212,232,.6)' }} />
                      </div>
                    )}

                    <div className="flex items-start justify-between gap-3 mb-4">
                      <h3 className="font-semibold truncate min-w-0 flex-1">{p.title}</h3>
                      <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
                        <span className={`font-mono text-[11px] tracking-wider px-2 sm:px-2.5 py-1 rounded-md border ${badge.cls}`}>{badge.text}</span>
                        {(p.status === 'completed' || p.status === 'failed') && (
                          <button onClick={() => retryProject(p.id)} title="再処理" className="p-1 text-[#5A6B82] hover:text-[#2DD4E8] transition text-lg leading-none">↻</button>
                        )}
                        <button onClick={() => deleteProject(p.id)} title="削除" className="p-1 text-[#5A6B82] hover:text-[#FF6B85] transition text-lg leading-none">✕</button>
                      </div>
                    </div>

                    {active && (
                      <div className="font-mono text-xs sm:text-sm text-[#FFB86B] break-words">{p.progress || (p.status === 'queued' ? '順番待ち…' : '処理中…')}</div>
                    )}
                    {p.status === 'failed' && (
                      <p className="text-xs sm:text-sm text-[#FF6B85] break-words">{p.progress || '処理に失敗しました。'}</p>
                    )}

                    {p.status === 'completed' && p.clips && p.clips.length > 0 && (
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {[...p.clips].sort((a, b) => b.viral_score - a.viral_score).map((clip) => (
                          <div key={clip.id} className="rounded-xl border border-[#212B3A] bg-[#0B111B] p-4 flex flex-col">
                            <div className="flex items-start gap-3 mb-3">
                              <ScoreGauge score={clip.viral_score} />
                              <div className="min-w-0">
                                <div className="font-mono text-[10px] tracking-wider text-[#5A6B82] mb-1">{clip.start_sec}s → {clip.end_sec}s</div>
                                <h4 className="text-sm font-bold leading-snug line-clamp-2">{clip.hook_title}</h4>
                              </div>
                            </div>
                            <p className="text-[#7E8AA0] text-xs leading-relaxed mb-3 line-clamp-2">{clip.reason}</p>

                            {clip.output_key ? (
                              <div className="mt-auto space-y-2">
                                <div className="mx-auto w-full max-w-[230px] sm:max-w-[210px] rounded-lg overflow-hidden border border-[#212B3A] bg-black aspect-[9/16]">
                                  <video
                                    className="w-full h-full object-contain"
                                    src={`${R2_PUBLIC_URL}/${clip.output_key}`}
                                    controls
                                    playsInline
                                    preload="metadata"
                                    onLoadedMetadata={(e) => { e.currentTarget.muted = false; e.currentTarget.volume = 1 }}
                                  />
                                </div>
                                <div className="flex gap-2">
                                  <button
                                    onClick={() => copyTitle(clip)}
                                    className="flex-1 text-xs font-semibold py-2.5 sm:py-2 rounded-lg border border-[#212B3A] text-[#8A94A6] hover:text-[#E6EBF2] hover:border-[#3A4759] transition"
                                  >{copiedId === clip.id ? '✓ コピー済み' : 'タイトルをコピー'}</button>
                                  <button
                                    onClick={() => downloadClip(clip.output_key!, `shortssniper_${clip.id}.mp4`)}
                                    className="flex-1 text-xs font-bold py-2.5 sm:py-2 rounded-lg bg-[#2DD4E8] text-[#04121a] hover:brightness-110 transition shadow-[0_0_22px_-8px_rgba(45,212,232,.8)]"
                                  >ダウンロード</button>
                                </div>
                              </div>
                            ) : (
                              <div className="mt-auto text-xs text-[#FFB86B] font-mono">書き出し中…</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </main>
    </div>
  )
}