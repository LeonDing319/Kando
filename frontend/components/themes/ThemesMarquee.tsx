'use client'

// 主题页的无限流动卡片墙：6 列卡片从上往下慢慢流，无限循环。
// 每列的顺序、起点、速度都不一样，横向不对齐，看起来没有规律。
// 卡片从顶部完整地出来，滑到条带最底下一小段时自然渐隐消失，不会被底边硬切一刀。
// 渐隐不能给整块区域套遮罩：遮罩会让卡片的磨砂透不到后面的背景。
// 所以每张卡片自己带一层渐隐遮罩，按它当前的位置算出渐隐落在卡片的哪一段。

import { useEffect, useMemo, useRef } from 'react'

const COLUMNS = 6
const FADE = 56           // 条带最底下这么多像素里，卡片从实到完全透明
const SPEED_MIN = 14      // 每秒往下流动的像素数，每列在这个范围里取一个
const SPEED_MAX = 22

// 固定种子的随机数：服务端和浏览器算出来的打乱顺序一样，页面不会闪
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(items: T[], rand: () => number): T[] {
  const out = [...items]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

type Column<T> = { items: T[]; speed: number; start: number }

export default function ThemesMarquee<T extends { id: number }>({
  themes,
  renderCard,
}: {
  themes: T[]
  renderCard: (theme: T) => React.ReactNode
}) {
  // 每列一份打乱后的主题顺序，再给一个速度和起点（0 到 1 之间，表示一圈里走到哪了）
  const columns: Column<T>[] = useMemo(
    () => Array.from({ length: COLUMNS }, (_, c) => {
      const rand = seeded(c * 7919 + themes.length)
      return {
        items: shuffled(themes, rand),
        speed: SPEED_MIN + rand() * (SPEED_MAX - SPEED_MIN),
        start: rand(),
      }
    }),
    [themes],
  )

  const areaRef = useRef<HTMLDivElement>(null)
  const trackRefs = useRef<(HTMLDivElement | null)[]>([])

  useEffect(() => {
    const area = areaRef.current
    if (!area) return
    // 每列当前往下走了多少。所有列一直在流动，鼠标停在上面也不暂停
    const state = columns.map(() => ({ offset: -1 }))
    let last = performance.now()
    let frame = 0

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05)
      last = now
      const height = area.clientHeight

      columns.forEach((col, c) => {
        const track = trackRefs.current[c]
        if (!track || track.children.length < col.items.length * 2) return
        const cards = Array.from(track.children) as HTMLElement[]
        // 一整圈的长度直接量：第二轮第一张卡片的位置。卡片高度不完全一样，不能用「一张的高度 × 张数」去估，
        // 估错了每次循环接缝都会往回跳一段，看起来像在往上走
        const loop = cards[col.items.length].offsetTop - cards[0].offsetTop
        if (loop <= 0) return

        const s = state[c]
        if (s.offset < 0) s.offset = col.start * loop
        s.offset = (s.offset + col.speed * dt) % loop

        // 轨道里放了两圈卡片，整体往下挪：位置在 -loop 到 0 之间循环，看起来就是无限往下流
        const y = s.offset - loop
        track.style.transform = `translate3d(0, ${y}px, 0)`

        // 每张卡片的渐隐遮罩：把条带底部那段渐隐换算到卡片自己的坐标里（从卡片顶部量起）
        cards.forEach((el) => {
          const top = y + el.offsetTop
          const solidUntil = height - FADE - top   // 这个位置以上完全不透明
          const goneAt = height - top              // 到这个位置完全透明，正好是条带底边
          const mask = `linear-gradient(to bottom, #000 ${solidUntil}px, transparent ${goneAt}px)`
          el.style.maskImage = mask
          el.style.webkitMaskImage = mask
        })
      })
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [columns])

  return (
    <div className="themes_marquee" ref={areaRef}>
      {columns.map((col, c) => (
        <div key={c} className="themes_marquee_col">
          <div className="themes_marquee_track" ref={(el) => { trackRefs.current[c] = el }}>
            {[...col.items, ...col.items].map((theme, i) => (
              <div key={`${theme.id}-${i}`} className="themes_marquee_item">
                {renderCard(theme)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
