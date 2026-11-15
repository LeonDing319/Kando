'use client'

// 主题页的无限流动卡片墙：6 列卡片从上往下慢慢流，无限循环。
// 每列的顺序、起点、速度都不一样，横向不对齐，看起来没有规律。
// 卡片从顶部完整地出来，越往下越淡，到底部消失。
// 渐隐不能给整块区域套遮罩：遮罩会让卡片的磨砂透不到后面的背景，所以按每张卡片的位置单独算透明度。

import { useEffect, useMemo, useRef } from 'react'

const COLUMNS = 6
const FADE_START = 0.42   // 从区域高度的 42% 处开始变淡，到最底下完全消失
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
  const hovered = useRef<boolean[]>(Array(COLUMNS).fill(false))

  useEffect(() => {
    const area = areaRef.current
    if (!area) return
    // 每列：当前往下走了多少，当前速度（鼠标悬停时慢慢停下，离开再慢慢恢复）
    const state = columns.map((col) => ({ offset: -1, speed: col.speed }))
    let last = performance.now()
    let frame = 0

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05)
      last = now
      const height = area.clientHeight
      const fadeFrom = height * FADE_START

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
        const target = hovered.current[c] ? 0 : col.speed
        s.speed += (target - s.speed) * Math.min(1, dt * 4)
        s.offset = (s.offset + s.speed * dt) % loop

        // 轨道里放了两圈卡片，整体往下挪：位置在 -loop 到 0 之间循环，看起来就是无限往下流
        const y = s.offset - loop
        track.style.transform = `translate3d(0, ${y}px, 0)`

        // 每张卡片按它在区域里的实际位置算透明度：上面完全不透明，过了渐隐起点越往下越淡
        cards.forEach((el) => {
          const mid = y + el.offsetTop + el.offsetHeight / 2
          const fade = mid <= fadeFrom ? 1 : Math.max(0, 1 - (mid - fadeFrom) / (height - fadeFrom))
          el.style.opacity = String(fade)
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
        <div
          key={c}
          className="themes_marquee_col"
          onMouseEnter={() => { hovered.current[c] = true }}
          onMouseLeave={() => { hovered.current[c] = false }}
        >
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
