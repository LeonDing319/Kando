'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import ThemeGraphCard from '@/components/themes/ThemeGraphCard'
import { preloadThemePhotos } from '@/components/themes/ThemeGraph3D'

export type Material = {
  id: number | string
  url: string
  type: string | null
  preview_url: string | null
}

export type Theme = {
  id: number
  name: string
  member_count: number
  created_at: number
  materials: Material[]
}

function formatDate(ts: number): string {
  const d = new Date(ts * 1000)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y} / ${m} / ${day}`
}

// 卡片封面排版：6 张以内有几张放几张，超过 6 张放 6 张，最后一张角上标 +N
// 1 张：整张；2 张：并排；3 张：左边一张大的，右边上下两张；4 张：四宫格；
// 5 张：左边一张大的，右边四宫格；6 张：一张大图占左上角，另外 5 张排在它右边和下面
// 用户收藏的图和 Agent 带回的图都算
function CardImage({ materials }: { materials: Material[] }) {
  const previews = materials
    .map((m) => m.preview_url)
    .filter((u): u is string => !!u)

  if (previews.length === 0) {
    return <div className="themes_card_image themes_card_image_empty" />
  }

  const count = Math.min(previews.length, 6)
  const show = previews.slice(0, count)
  const overflow = previews.length - count

  return (
    <div className={`themes_card_image themes_card_image_${count}`}>
      {show.map((url, i) => (
        <div key={i} className="themes_card_image_tile">
          <img src={url} alt="" />
          {count === 6 && i === 5 && overflow > 0 && (
            <span className="themes_card_image_more">+{overflow}</span>
          )}
        </div>
      ))}
    </div>
  )
}

export default function ThemesClient({
  initialData,
}: {
  initialData: Theme[] | null
}) {
  const router = useRouter()
  const [closing, setClosing] = useState(false)
  const [activeTheme, setActiveTheme] = useState<Theme | null>(null)

  const handleClose = () => {
    setClosing(true)
    setTimeout(() => router.push('/'), 100)
  }

  const total = initialData?.length ?? null

  // 一进主题页就提前加载所有主题的照片，点开哪个主题都不用等
  useEffect(() => {
    if (!initialData) return
    preloadThemePhotos(
      initialData.flatMap((t) => t.materials.map((m) => m.preview_url).filter((u): u is string => !!u)),
    )
  }, [initialData])

  return (
    <main className={closing ? 'themes_root closing' : 'themes_root'}>
      <button
        type="button"
        className="themes_close"
        onClick={handleClose}
        aria-label="Close"
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <line x1="3" y1="3" x2="11" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <line x1="11" y1="3" x2="3" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>

      <header className="themes_header">
        <div className="themes_title">THEMES</div>
        {total !== null && <div className="themes_count">{total} themes</div>}
      </header>

      {initialData === null && (
        <div className="themes_status">Failed to load. Make sure backend is running on :8000.</div>
      )}

      {initialData !== null && initialData.length === 0 && (
        <div className="themes_status">No themes yet. Try uploading something.</div>
      )}

      {initialData !== null && initialData.length > 0 && (
        <div className="themes_grid">
          {initialData.map((theme) => {
            return (
              <article
                key={theme.id}
                className="themes_card"
                onClick={() => setActiveTheme(theme)}
                style={{ cursor: 'pointer' }}
              >
                <CardImage materials={theme.materials} />
                <div className="themes_card_meta">
                  <div className="themes_card_date">{formatDate(theme.created_at)}</div>
                  <div className="themes_card_title">{theme.name}</div>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {activeTheme && (
        <ThemeGraphCard
          themeId={activeTheme.id}
          themeName={activeTheme.name}
          themeCreatedAt={activeTheme.created_at}
          onClose={() => setActiveTheme(null)}
        />
      )}
    </main>
  )
}
