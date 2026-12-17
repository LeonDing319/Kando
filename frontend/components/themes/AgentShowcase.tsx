'use client'

import { useEffect, useRef, useState } from 'react'
import { TraceView, type TraceStep } from './AgentPanel'
import type { Theme } from '@/app/themes/themes-client'

const BACKEND_URL = 'http://127.0.0.1:8000'
// 推理步骤往下走的速度，每秒多少像素
const PX_PER_SEC = 15.4
// 标题和交付块全部显现完的时刻（秒）：等 2 秒加 3.5 秒渐显
const INTRO_DONE_S = 5.5
const FILL_S = 3     // 开始滚后几秒内把滚动区填满
const DECAY_S = 1.2  // 快出来的那截速度衰减的快慢：越小降速越快

// Agent 页正中间的展示区：上面一行大字 KANDO AGENT，
// 下面是 Agent 最近一次带回节点的推理轨迹。
// 最上面固定放「完成了什么」，下面的推理步骤按顺序一条条从顶上冒出来往下走，越往下越淡，像慢慢隐进背景里。

// 英文格式的完成时间，例如 Nov 16, 2026 · 4:52 PM
function formatTime(ts: number): string {
  const d = new Date(ts * 1000)
  const date = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return `${date} · ${time}`
}

// 打字机节奏：一个字一个字打出来，停 5 秒，再一个字一个字退掉，空一会儿，重来
const TYPE_MS = 70      // 打一个字
const HOLD_MS = 5000    // 打完停留
const ERASE_MS = 40     // 退一个字
const EMPTY_MS = 1200   // 全退完空着

// 完成时间的打字机效果：字尾跟着一个下划线光标，打字和退格时常亮，停着时一闪一闪。
// 外框按整串字的宽度占好位置（等宽字，一个字一个 ch），打字时左右不会跳
function TypewriterTime({ text }: { text: string }) {
  const [shown, setShown] = useState(0)
  const [typing, setTyping] = useState(true)

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let count = 0
    const type = () => {
      setTyping(true)
      count += 1
      setShown(count)
      if (count < text.length) timer = setTimeout(type, TYPE_MS)
      else {
        setTyping(false)
        timer = setTimeout(erase, HOLD_MS)
      }
    }
    const erase = () => {
      setTyping(true)
      count -= 1
      setShown(count)
      if (count > 0) timer = setTimeout(erase, ERASE_MS)
      else {
        setTyping(false)
        timer = setTimeout(type, EMPTY_MS)
      }
    }
    timer = setTimeout(type, TYPE_MS)
    return () => clearTimeout(timer)
  }, [text])

  return (
    <span className="agent_showcase_time" style={{ width: `${text.length + 1}ch` }}>
      {text.slice(0, shown)}
      <span className={`agent_showcase_cursor${typing ? '' : ' blink'}`}>_</span>
    </span>
  )
}

type Material = {
  id: number | string
  title: string
  type: string | null
  trace: TraceStep[] | null
  created_at: number | null
}

// 后端返回的主题：素材里多带了轨迹和时间
type ThemeWithMaterials = Omit<Theme, 'materials'> & { materials: (Theme['materials'][number] & Material)[] }

export default function AgentShowcase({
  refreshKey,
  onOpen,
}: {
  refreshKey: number
  // 点 Complete 时调用：打开这个节点所在的主题，并直接显示这个节点
  onOpen: (theme: Theme, nodeId: string) => void
}) {
  const [steps, setSteps] = useState<TraceStep[] | null>(null)
  const [finishedAt, setFinishedAt] = useState<number | null>(null)
  const [target, setTarget] = useState<{ theme: Theme; nodeId: string; title: string } | null>(null)

  // 拿所有主题和里面的素材，挑出 Agent 带回、带轨迹、时间最新的那一个，同时记下它在哪个主题。
  // refreshKey 变了就重新拿一次：关掉主题卡片时可能刚跑完一轮
  useEffect(() => {
    let cancelled = false
    fetch(`${BACKEND_URL}/themes`)
      .then((res) => res.json())
      .then((themes: ThemeWithMaterials[]) => {
        const candidates = themes.flatMap((theme) =>
          theme.materials
            .filter((m) => m.type === 'agent_expansion' && m.trace && m.trace.length > 0)
            .map((m) => ({ theme, m })),
        )
        const latest = candidates.sort((a, b) => (b.m.created_at ?? 0) - (a.m.created_at ?? 0))[0]
        if (cancelled) return
        setSteps(latest?.m.trace ?? null)
        setFinishedAt(latest?.m.created_at ?? null)
        setTarget(latest ? { theme: latest.theme, nodeId: String(latest.m.id), title: latest.m.title } : null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  // 完成那一步固定在最上面，换成交付口吻：
  // 标题 Delivered · Proactive Agent；正文说趁你不在找到了什么、放进了哪个主题；名言照用原来的
  const completeStep = steps?.find((s) => s.status === 'complete') ?? null
  const deliveredLine = target
    ? `While you were away, I found "${target.title}" for your ${target.theme.name} space.`
    : completeStep?.result[0] ?? ''
  const quote = completeStep?.result[1] ?? ''
  // 步骤整列往下走，新的从顶上进来：所以倒过来排，第 1 步在最下面最先进场，之后第 2、3 步依次从顶上冒出来
  const rest = steps ? steps.filter((s) => s.status !== 'complete').reverse() : []

  // 轨迹的滚动由代码一帧一帧算位置：
  // 第 5.5 秒（标题和交付块全部显现完）开始，先快速往下滚，3 秒内把滚动区填满，
  // 速度再慢慢降下来，平滑地接上平时的速度 PX_PER_SEC，之后一直这样无缝循环
  const loopRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const copyRef = useRef<HTMLDivElement>(null)
  // 进页面的时刻：挂上页面时记一次
  const mountedAtRef = useRef(0)
  useEffect(() => {
    mountedAtRef.current = performance.now()
  }, [])
  useEffect(() => {
    let frame = 0
    const tick = (now: number) => {
      const track = trackRef.current
      const copy = copyRef.current
      const loop = loopRef.current
      if (track && copy && loop) {
        const H = copy.offsetHeight                       // 一份步骤的高度
        const A = Math.min(loop.clientHeight, H)          // 3 秒内要滚出来的距离：填满滚动区
        const t = Math.max(0, (now - mountedAtRef.current) / 1000 - INTRO_DONE_S)
        // 速度 = 平时速度 + 多出来的一截，多出来的那截随时间慢慢衰减（衰减快慢由 DECAY_S 定）。
        // 起始速度 V 反算出来：保证前 FILL_S 秒正好走完 A
        const v0 = PX_PER_SEC
        const k = DECAY_S * (1 - Math.exp(-FILL_S / DECAY_S))
        const extra = Math.max(0, (A - v0 * FILL_S) / k)
        const p = v0 * t + extra * DECAY_S * (1 - Math.exp(-t / DECAY_S))  // 已经往下走了多少
        // 轨道里排了两份：开始时两份都藏在上面（-2H），走完第一份后在 -H 到 0 之间循环
        const y = p < H ? -2 * H + p : -H + ((p - H) % H)
        track.style.transform = `translate3d(0, ${y}px, 0)`
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [steps])

  return (
    <div className="agent_showcase">
      <div className="agent_showcase_title">Kando Agent</div>
      {steps && (
        <div className="agent_showcase_trace">
          {completeStep && (
            // 交付块整块可以点：四个角定时闪，鼠标放上去常亮，点了打开这个节点
            <div
              className="agent_showcase_complete"
              role="button"
              tabIndex={0}
              onClick={() => target && onOpen(target.theme, target.nodeId)}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && target) onOpen(target.theme, target.nodeId)
              }}
            >
              {/* 背后一层磨砂玻璃（和侧边栏同一种，更轻）：范围和四个角一样大，没有边线，四边朦胧地化开。
                  模糊写在行内：写在 class 里背景太淡时浏览器会省掉不画 */}
              <span
                className="agent_showcase_glass"
                style={{
                  backdropFilter: 'blur(16px) saturate(100%)',
                  WebkitBackdropFilter: 'blur(16px) saturate(100%)',
                }}
              />
              <span className="agent_showcase_corner tl" />
              <span className="agent_showcase_corner tr" />
              <span className="agent_showcase_corner bl" />
              <span className="agent_showcase_corner br" />
              {/* 第一行：左边星星加交付标题，右边完成时间，上下居中对齐 */}
              <div className="agent_showcase_head">
                <span className="agent_trace_star">✦</span>
                <span className="agent_showcase_heading">Delivered · Proactive Agent</span>
                {finishedAt && <TypewriterTime text={formatTime(finishedAt)} />}
              </div>
              {/* 空一行再接正文；左边那条 └ 线拉长，穿过空行接到正文 */}
              <div className="agent_showcase_body">
                <span className="agent_showcase_elbow" />
                <div className="agent_showcase_result">{deliveredLine}</div>
                {quote && <div className="agent_showcase_quote">{quote}</div>}
              </div>
            </div>
          )}
          {rest.length > 0 && (
            <div className="agent_showcase_loop" ref={loopRef}>
              {/* 同一份步骤排两遍，整列往下走一份的高度后跳回开头，看起来就是无缝循环 */}
              <div className="agent_showcase_loop_track" ref={trackRef}>
                <div ref={copyRef} className="agent_showcase_loop_copy">
                  <TraceView steps={rest} />
                </div>
                <div className="agent_showcase_loop_copy" aria-hidden>
                  <TraceView steps={rest} />
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
