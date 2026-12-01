'use client'

import { useEffect, useRef, useState } from 'react'
import ThemeGraphCard from '@/components/themes/ThemeGraphCard'
import ThemesMarquee from '@/components/themes/ThemesMarquee'
import AgentShowcase from '@/components/themes/AgentShowcase'
import { preloadThemePhotos } from '@/components/themes/ThemeGraph3D'

// 主题页的背景：飞行速度 1.7，光的起伏 0.059，地形基础高度 0，地面偏移 2.3
const THEMES_BG = { speed: 1.7, fractalAmp: 0.059, terrainBaseHeight: 0, groundOffset: 2.3 }
const THEMES_BG_TRANSITION_MS = 3500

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
// 放哪几张、谁当大图由外面传进来：每次刷新随机挑一遍，停留期间不变
function CardImage({ previews }: { previews: string[] }) {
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

// 把一组图随机打乱（洗牌），用来给每个主题挑这次刷新的封面
function shuffle<T>(items: T[]): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

export default function ThemesClient({
  initialData,
}: {
  initialData: Theme[] | null
}) {
  const [activeTheme, setActiveTheme] = useState<Theme | null>(null)
  // 从中间 Complete 点进来时，打开主题后直接显示的那个节点
  const [activeNodeId, setActiveNodeId] = useState<string | undefined>(undefined)
  // 每关一次主题卡片加 1，让中间的轨迹重新拿最新一轮
  const [showcaseKey, setShowcaseKey] = useState(0)

  // 卡片封面每次从顶上重新落下来都换一组：图够 6 张就放满 6 张，不够就全放（不会明明有更多图却只放 4 张），挑哪几张、顺序、谁当大图都随机。
  // 每一次出现记一个编号（列、第几张、第几圈），同一个编号第一次用到时抽一组，之后一直用这组，
  // 这样卡片在屏幕上停留期间不会乱跳，只有绕回顶上重新出现时才换。
  // 页面打开前（服务器先画的那一版）不抽，按原顺序放前几张，避免两边对不上；卡片落下前是透明的，看不到换图
  const coversRef = useRef<Map<string, string[]>>(new Map())
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const pickCover = (theme: Theme, slot: string): string[] => {
    const all = theme.materials.map((m) => m.preview_url).filter((u): u is string => !!u)
    if (!mounted) return all.slice(0, 6)
    const cached = coversRef.current.get(slot)
    if (cached) return cached
    const picked = shuffle(all).slice(0, 6)
    coversRef.current.set(slot, picked)
    return picked
  }

  // Proactive 的状态：哪个主题正在后台跑，哪些主题有 Agent 主动带回、还没看过的新节点。每 5 秒问一次后端
  const [proactive, setProactive] = useState<{ running: number | null; unseen: Record<string, number[]> }>({
    running: null,
    unseen: {},
  })
  useEffect(() => {
    const load = () =>
      fetch('http://127.0.0.1:8000/proactive/status')
        .then((r) => r.json())
        .then(setProactive)
        .catch(() => {})
    load()
    const timer = setInterval(load, 5000)
    return () => clearInterval(timer)
  }, [])

  // 网址带 ?open=主题名&node=节点编号 时，进页面直接打开这个主题并选中这个节点（导出图片时用）
  useEffect(() => {
    const query = new URLSearchParams(window.location.search)
    const theme = initialData?.find((t) => t.name === query.get('open'))
    if (!theme) return
    setActiveNodeId(query.get('node') ?? undefined)
    setActiveTheme(theme)
  }, [initialData])

  // 主题页专属的背景参数：进来时从当前状态慢慢过渡过去，离开时再慢慢变回默认
  useEffect(() => {
    const send = (target: object | 'reset') => {
      window.dispatchEvent(new CustomEvent('kando:bg-params', {
        detail: { target, duration: THEMES_BG_TRANSITION_MS },
      }))
    }
    send(THEMES_BG)
    return () => send('reset')
  }, [])

  // 一进主题页就提前加载所有主题的照片，点开哪个主题都不用等
  useEffect(() => {
    if (!initialData) return
    preloadThemePhotos(
      initialData.flatMap((t) => t.materials.map((m) => m.preview_url).filter((u): u is string => !!u)),
    )
  }, [initialData])

  return (
    <main className="themes_root">
      <AgentShowcase
        refreshKey={showcaseKey}
        onOpen={(theme, nodeId) => {
          setActiveNodeId(nodeId)
          setActiveTheme(theme)
        }}
      />

      {initialData === null && (
        <div className="themes_status">Failed to load. Make sure backend is running on :8000.</div>
      )}

      {initialData !== null && initialData.length === 0 && (
        <div className="themes_status">No themes yet. Try uploading something.</div>
      )}

      {initialData !== null && initialData.length > 0 && (
        <ThemesMarquee
          themes={initialData}
          dimmed={activeTheme !== null}
          renderCard={(theme, slot) => {
              const previews = pickCover(theme, slot)
              return (
              <article
                className="themes_card"
                onClick={() => {
                  // 有没看过的新节点就直接打开它，看过以后标记自己消失
                  const fresh = proactive.unseen[String(theme.id)]?.[0]
                  setActiveNodeId(fresh == null ? undefined : String(fresh))
                  setActiveTheme(theme)
                }}
                style={{
                  cursor: 'pointer',
                  // 磨砂写在行内：写在 class 里背景近乎透明时浏览器会省掉不画
                  backdropFilter: 'blur(15px) saturate(100%)',
                  WebkitBackdropFilter: 'blur(15px) saturate(100%)',
                }}
              >
                <CardImage previews={previews} />
                <div className="themes_card_meta">
                  <div className="themes_card_title">{theme.name}</div>
                  {proactive.running === theme.id && <div className="themes_card_flag running">✦ Thinking</div>}
                  {proactive.running !== theme.id && proactive.unseen[String(theme.id)] && (
                    <div className="themes_card_flag">✦ New</div>
                  )}
                  {(() => {
                    // 这次封面没露出来的还有几张就写 +N
                    const hidden = theme.materials.filter((m) => m.preview_url).length - previews.length
                    return hidden > 0 && <div className="themes_card_count">+{hidden}</div>
                  })()}
                </div>
              </article>
              )
          }}
        />
      )}

      {activeTheme && (
        <ThemeGraphCard
          themeId={activeTheme.id}
          themeName={activeTheme.name}
          themeCreatedAt={activeTheme.created_at}
          initialSelectedId={activeNodeId}
          onClose={() => {
            setActiveTheme(null)
            setShowcaseKey((k) => k + 1)
          }}
        />
      )}
    </main>
  )
}
