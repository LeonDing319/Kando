'use client'

// 主题页的无限流动卡片墙：6 列卡片从上往下慢慢流，无限循环。
// 每列的顺序、起点、速度都不一样，横向不对齐，看起来没有规律。
// 卡片从屏幕顶边出来，流到一条往下兜的弧线时自然渐隐消失：弧线在屏幕中间最低，两边往上翘。
// 渐隐不能给整块区域套遮罩：遮罩会让卡片的磨砂透不到后面的背景。
// 所以每张卡片自己带一层椭圆遮罩，椭圆是整个屏幕共用的同一个，按卡片在屏幕上的位置换算过去，
// 所有卡片拼起来就是一条连贯的弧线。

import { useEffect, useMemo, useRef, useState } from 'react'

const COLUMNS = 6
// 弧线形状：屏幕中间最低处在屏幕高度的 45%，左右两个屏幕边缘翘到 12%
const ARC_DEPTH = 0.45
const ARC_EDGE = 0.12
const FADE = 64           // 弧线内侧这么多像素里，卡片从实到完全透明（56 加大 15%）
const SPEED_MIN = 18.5    // 每秒往下流动的像素数，每列在这个范围里取一个（14 到 22 起，先后两次各加快 15%）
const SPEED_MAX = 29.1
// 刚进页面时卡片在原位正常流动：先等标题和交付块显现完（第 5.5 秒），
// 和中间轨迹同一时刻开始，再用 3.5 秒从完全透明到完全显现
const INTRO_DELAY_MS = 5500
const INTRO_MS = 3500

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
  renderCard: (theme: T, slot: string) => React.ReactNode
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

  // 每列已经绕了几圈。轨道里放了两圈卡片：后一圈是正在屏幕里的，前一圈在它上方等着落下来。
  // 绕一圈时整条轨道往回跳，后一圈卡片接替前一圈的位置，所以它接着用前一圈的封面（圈号 = 当前圈 - 1），
  // 前一圈跳到屏幕上方，换成新的圈号，封面就重新抽一组
  const [passes, setPasses] = useState<number[]>(() => Array(COLUMNS).fill(0))

  const areaRef = useRef<HTMLDivElement>(null)
  const trackRefs = useRef<(HTMLDivElement | null)[]>([])

  useEffect(() => {
    const area = areaRef.current
    if (!area) return
    // 每列当前往下走了多少。所有列一直在流动，鼠标停在上面也不暂停
    const state = columns.map(() => ({ offset: -1 }))
    let last = performance.now()
    // 渐显从画面第一次真正刷新的那一帧开始计时：第一次进页面要编译和加载，挂上去时就计时会提前跑完
    let enteredAt = -1
    let frame = 0

    const tick = (now: number) => {
      if (enteredAt < 0) enteredAt = now
      const dt = Math.min((now - last) / 1000, 0.05)
      last = now
      // 弧线是一个椭圆的下半边：圆心在屏幕顶边正中，竖半径到中间最低点，横半径让它在屏幕两边正好翘到 ARC_EDGE
      const box = area.getBoundingClientRect()
      const W = window.innerWidth
      const H = window.innerHeight
      const ry = H * ARC_DEPTH
      const rx = (W / 2) / Math.sqrt(1 - (ARC_EDGE / ARC_DEPTH) ** 2)
      const solid = Math.max(0, 100 - (FADE / ry) * 100)   // 渐隐从椭圆半径的这个百分比开始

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
        s.offset += col.speed * dt
        if (s.offset >= loop) {
          s.offset %= loop
          setPasses((prev) => prev.map((n, i) => (i === c ? n + 1 : n)))
        }

        // 轨道里放了两圈卡片，整体往下挪：位置在 -loop 到 0 之间循环，看起来就是无限往下流
        const base = s.offset - loop

        // 刚进页面：卡片就在原位正常流动，等 5.5 秒后用 3.5 秒从完全透明慢慢显现。
        // 不能给整列调透明度：整列变透明时卡片的磨砂会失效，满了的那一刻突然冒出来。
        // 所以把透明度写进每张卡片自己的遮罩里（遮罩的实色部分从全透明慢慢变成全实）
        const p = Math.min(1, Math.max(0, (now - enteredAt - INTRO_DELAY_MS) / INTRO_MS))
        const alpha = (1 - Math.cos(Math.PI * p)) / 2
        track.style.opacity = '1'
        const y = base
        track.style.transform = `translate3d(0, ${y}px, 0)`

        // 每张卡片的遮罩：把屏幕上那个椭圆的圆心换算到卡片自己的坐标里。
        // 省性能的关键：改一次遮罩，这张卡片连同它的磨砂都要整张重画。
        // 绝大多数卡片要么整张在弧线里（完全不透明），要么整张已经流出弧线（完全看不见），
        // 只有骑在弧线上的那几张才需要每帧算渐隐。所以先判断卡片在哪一边：
        //   整张在里面 → 不要遮罩，直接显示（只在状态变化时改一次，之后不碰）
        //   整张在外面 → 直接藏起来（同上）
        //   骑在线上   → 每帧照常算遮罩
        // 刚进页面渐显那 3.5 秒，所有看得见的卡片都要带透明度，统一走「骑在线上」这条路
        const colLeft = box.left + (track.parentElement?.offsetLeft ?? 0)
        const solidT = solid / 100
        // 屏幕上一点到椭圆中心的「椭圆距离」：1 是弧线本身，小于 solidT 是完全不透明的部分
        const ellipseT = (x: number, yy: number) => Math.hypot((x - W / 2) / rx, yy / ry)
        cards.forEach((el) => {
          const cardTop = box.top + y + el.offsetTop
          const x0 = colLeft
          const x1 = colLeft + el.offsetWidth
          const y0 = cardTop
          const y1 = cardTop + el.offsetHeight
          // 离椭圆中心最远的是四个角之一，最近的是矩形上离中心最近的那一点
          const farT = Math.max(ellipseT(x0, y0), ellipseT(x1, y0), ellipseT(x0, y1), ellipseT(x1, y1))
          const nearT = ellipseT(Math.min(Math.max(W / 2, x0), x1), Math.min(Math.max(0, y0), y1))
          const where = nearT >= 1 ? 'out' : farT <= solidT && alpha >= 1 ? 'in' : 'edge'

          if (where === 'edge') {
            const cx = W / 2 - colLeft
            const cy = 0 - cardTop
            const mask = `radial-gradient(ellipse ${rx}px ${ry}px at ${cx}px ${cy}px, rgba(0, 0, 0, ${alpha}) ${solid}%, transparent 100%)`
            el.style.maskImage = mask
            el.style.webkitMaskImage = mask
            if (el.dataset.where !== 'edge') el.style.visibility = 'visible'
          } else if (el.dataset.where !== where) {
            el.style.maskImage = 'none'
            el.style.webkitMaskImage = 'none'
            el.style.visibility = where === 'in' ? 'visible' : 'hidden'
          }
          el.dataset.where = where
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
                {renderCard(theme, `${c}-${i % col.items.length}-${passes[c] - (i < col.items.length ? 0 : 1)}`)}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
