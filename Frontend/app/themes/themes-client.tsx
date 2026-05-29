'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import ThemeGraphCard from '@/components/ThemeGraphCard'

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

function CardImage({ materials }: { materials: Material[] }) {
  const previews = materials
    .map((m) => m.preview_url)
    .filter((u): u is string => !!u)

  if (previews.length === 0) {
    return <div className="themes_card_image themes_card_image_empty" />
  }
  if (previews.length === 1) {
    return (
      <div className="themes_card_image themes_card_image_one">
        <img src={previews[0]} alt="" />
      </div>
    )
  }
  if (previews.length === 2) {
    return (
      <div className="themes_card_image themes_card_image_two">
        {previews.map((url, i) => (
          <img key={i} src={url} alt="" />
        ))}
      </div>
    )
  }
  if (previews.length === 3) {
    return (
      <div className="themes_card_image themes_card_image_three">
        <img src={previews[0]} alt="" />
        <div className="themes_card_image_three_right">
          <img src={previews[1]} alt="" />
          <img src={previews[2]} alt="" />
        </div>
      </div>
    )
  }
  if (previews.length === 4) {
    return (
      <div className="themes_card_image themes_card_image_four">
        {previews.map((url, i) => (
          <img key={i} src={url} alt="" />
        ))}
      </div>
    )
  }

  const layout =
    previews.length >= 9
      ? { count: 9, cols: 3, rows: 3 }
      : previews.length >= 6
        ? { count: 6, cols: 3, rows: 2 }
        : { count: 4, cols: 2, rows: 2 }
  const show = previews.slice(0, layout.count)
  const overflow = previews.length - layout.count
  return (
    <div
      className="themes_card_image themes_card_image_grid"
      style={{
        gridTemplateColumns: `repeat(${layout.cols}, 1fr)`,
        gridTemplateRows: `repeat(${layout.rows}, 1fr)`,
      }}
    >
      {show.map((url, i) => {
        const isLast = i === layout.count - 1 && overflow > 0
        return (
          <div key={i} className="themes_card_image_tile">
            <img src={url} alt="" />
            {isLast && (
              <span className="themes_card_image_more">+{overflow}</span>
            )}
          </div>
        )
      })}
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

  const isGraphTheme = (t: Theme) => t.name === 'art' && t.member_count >= 10

  const total = initialData?.length ?? null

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
            const clickable = isGraphTheme(theme)
            return (
              <article
                key={theme.id}
                className="themes_card"
                onClick={clickable ? () => setActiveTheme(theme) : undefined}
                style={clickable ? { cursor: 'pointer' } : undefined}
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
