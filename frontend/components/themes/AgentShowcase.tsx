'use client'

import { useEffect, useRef, useState } from 'react'
import { TraceView, type TraceStep } from './AgentPanel'
import type { Theme } from '@/app/themes/themes-client'

const BACKEND_URL = 'http://127.0.0.1:8000'
// 推理步骤往下走的速度，每秒多少像素
const PX_PER_SEC = 15.4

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

  // 完成那一步固定在最上面；其余的推理步骤放在下面循环滚动
  // 完成那一步换成交付口吻：标题写 Delivered · Proactive Agent，
  // 第一行说趁你不在找到了什么、放进了哪个主题；第二行名言不变
  const complete = steps
    ? steps
        .filter((s) => s.status === 'complete')
        .map((s) => ({
          ...s,
          tool: 'Delivered · Proactive Agent',
          args: '',
          result: target
            ? [`While you were away, I found "${target.title}" for your ${target.theme.name} space.`, ...s.result.slice(1)]
            : s.result,
        }))
    : []
  // 步骤整列往下走，新的从顶上进来：所以倒过来排，第 1 步在最下面最先进场，之后第 2、3 步依次从顶上冒出来
  const rest = steps ? steps.filter((s) => s.status !== 'complete').reverse() : []

  // 滚动速度固定：量出一份步骤有多高，按每秒 PX_PER_SEC 像素算出滚完一圈要几秒
  const copyRef = useRef<HTMLDivElement>(null)
  const [loopSeconds, setLoopSeconds] = useState(0)
  useEffect(() => {
    const el = copyRef.current
    if (!el) return
    const measure = () => setLoopSeconds(el.offsetHeight / PX_PER_SEC)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [steps])

  return (
    <div className="agent_showcase">
      <div className="agent_showcase_title">Kando Agent</div>
      {steps && (
        <div className="agent_showcase_trace">
          {complete.length > 0 && (
            // Complete 整块可以点：鼠标放上去四个角出现白色圆角线，点了打开这个节点
            // 最上面靠右写这一轮完成的时间
            <div
              className="agent_showcase_complete"
              role="button"
              tabIndex={0}
              onClick={() => target && onOpen(target.theme, target.nodeId)}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && target) onOpen(target.theme, target.nodeId)
              }}
            >
              <span className="agent_showcase_corner tl" />
              <span className="agent_showcase_corner tr" />
              <span className="agent_showcase_corner bl" />
              <span className="agent_showcase_corner br" />
              {/* 完成时间单独一行，靠右放在交付标题上面：标题太长，同一行放不下 */}
              {finishedAt && <div className="agent_showcase_time">{formatTime(finishedAt)}</div>}
              <TraceView steps={complete} />
            </div>
          )}
          {rest.length > 0 && (
            <div className="agent_showcase_loop">
              {/* 同一份步骤排两遍，整列往下走一份的高度后瞬间回到开头，看起来就是无缝循环 */}
              <div
                className="agent_showcase_loop_track"
                style={{ animationDuration: `${loopSeconds}s` }}
              >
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
