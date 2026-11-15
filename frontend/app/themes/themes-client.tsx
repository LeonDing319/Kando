'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import ThemeGraphCard from '@/components/themes/ThemeGraphCard'
import ThemesMarquee from '@/components/themes/ThemesMarquee'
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
  cover_id: number | null
  materials: Material[]
}

// 卡片封面排版：6 张以内有几张放几张，超过 6 张放 6 张。没露出来的张数写在卡片右下角（+N），不在图上标
// 1 张：整张；2 张：并排；3 张：左边一张大的，右边上下两张；4 张：四宫格；
// 5 张：左边一张大的，右边四宫格；6 张：一张大图占左上角，另外 5 张排在它右边和下面
// 用户收藏的图和 Agent 带回的图都算
// 主题设了封面图（cover_id）就把那张排第一，放在左上角大图的位置
function CardImage({ materials, coverId }: { materials: Material[]; coverId: number | null }) {
  const ordered = coverId == null
    ? materials
    : [...materials.filter((m) => m.id === coverId), ...materials.filter((m) => m.id !== coverId)]
  const previews = ordered
    .map((m) => m.preview_url)
    .filter((u): u is string => !!u)

  if (previews.length === 0) {
    return <div className="themes_card_image themes_card_image_empty" />
  }

  const count = Math.min(previews.length, 6)
  const show = previews.slice(0, count)

  return (
    <div className={`themes_card_image themes_card_image_${count}`}>
      {show.map((url, i) => (
        <div key={i} className="themes_card_image_tile">
          <img src={url} alt="" />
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
        <ThemesMarquee
          themes={initialData}
          renderCard={(theme) => (
              <article
                className="themes_card"
                onClick={() => setActiveTheme(theme)}
                style={{
                  cursor: 'pointer',
                  // 磨砂写在行内：写在 class 里背景近乎透明时浏览器会省掉不画
                  backdropFilter: 'blur(15px) saturate(100%)',
                  WebkitBackdropFilter: 'blur(15px) saturate(100%)',
                }}
              >
                <CardImage materials={theme.materials} coverId={theme.cover_id} />
                <div className="themes_card_meta">
                  <div className="themes_card_title">{theme.name}</div>
                  {(() => {
                    // 封面最多放 6 张，没露出来的还有几张就写 +N；6 张以内全放得下，不写
                    const hidden = theme.materials.filter((m) => m.preview_url).length - 6
                    return hidden > 0 && <div className="themes_card_count">+{hidden}</div>
                  })()}
                </div>
              </article>
          )}
        />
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
