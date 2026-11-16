'use client'

import { useEffect, useState } from 'react'
import { TraceView, type TraceStep } from './AgentPanel'

const BACKEND_URL = 'http://127.0.0.1:8000'

// Agent 页正中间的展示区：上面一行大字 KANDO AGENT，
// 下面是 Agent 最近一次带回节点的推理轨迹。
// 最上面先放「完成了什么」，下面接推理过程，越往下越淡，像慢慢隐进背景里。

type Material = {
  id: number | string
  type: string | null
  trace: TraceStep[] | null
  created_at: number | null
}

export default function AgentShowcase({ refreshKey }: { refreshKey: number }) {
  const [steps, setSteps] = useState<TraceStep[] | null>(null)

  // 拿全部素材，挑出 Agent 带回、带轨迹、时间最新的那一个。
  // refreshKey 变了就重新拿一次：关掉主题卡片时可能刚跑完一轮
  useEffect(() => {
    let cancelled = false
    fetch(`${BACKEND_URL}/materials`)
      .then((res) => res.json())
      .then((all: Material[]) => {
        const latest = all
          .filter((m) => m.type === 'agent_expansion' && m.trace && m.trace.length > 0)
          .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))[0]
        if (!cancelled) setSteps(latest?.trace ?? null)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshKey])

  // 完成那一步提到最上面，其余按原来的先后顺序排在下面
  const ordered = steps
    ? [...steps.filter((s) => s.status === 'complete'), ...steps.filter((s) => s.status !== 'complete')]
    : []

  return (
    <div className="agent_showcase">
      <div className="agent_showcase_title">Kando Agent</div>
      {ordered.length > 0 && (
        <div className="agent_showcase_trace">
          <TraceView steps={ordered} />
        </div>
      )}
    </div>
  )
}
