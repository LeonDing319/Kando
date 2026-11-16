'use client'

import { useEffect, useRef } from 'react'

// Agent 面板：点水晶球右下角的 Agent 按钮后，从右边滑出的黑底面板。
// 上面是这一轮的推理轨迹，下面的 History 是这个主题里 Agent 以前带回的节点，每个一张横向卡片。
// 水晶球区域的 Agent 按钮这时藏起来，换成面板右下角的金色 Run Agent，两个是同一个入口。

export type TraceStep = {
  id: number
  tool: string
  args: string
  status: 'running' | 'done' | 'error' | 'complete'
  result: string[]
}

export type AgentNode = {
  id: number | string
  title: string
  body: string
  preview_url: string | null
  created_at: number | null
  trace: TraceStep[] | null
}

// 推理轨迹：每一步一行，左边一个圆点（跑完绿色，正在跑灰色闪烁，出错红色），
// 加粗的工具名，括号里是参数，下面用 └ 接结果。
// 最后一步是整轮完成：圆点换成发光的金色星星，第二行是一句名言
export function TraceView({ steps }: { steps: TraceStep[] }) {
  return (
    <ol className="agent_trace">
      {steps.map((s) => (
        <li key={s.id} className="agent_trace_step">
          <div className="agent_trace_head">
            {s.status === 'complete' ? (
              <span className="agent_trace_star">✦</span>
            ) : (
              <span className={`agent_trace_dot ${s.status}`} />
            )}
            <span className="agent_trace_tool">{s.tool}</span>
            {s.args && <span className="agent_trace_args">({s.args})</span>}
          </div>
          {s.result.map((line, i) => (
            <div
              key={i}
              className={`agent_trace_line${s.status === 'complete' ? (i === 0 ? ' complete' : ' quote') : ''}`}
            >
              <span className="agent_trace_branch">{i === 0 ? '└' : ''}</span>
              <span>{line}</span>
            </div>
          ))}
        </li>
      ))}
    </ol>
  )
}

// 卡片上那行小字：优先用推理理由（最后一次提交成功的 Write 第一行结果），没有就用正文第一句。
// 提交可能先被打回几次，所以从后往前找
function cardSummary(node: AgentNode): string {
  const write = node.trace?.findLast((s) => s.tool === 'Write')
  if (write?.result[0]) return write.result[0]
  return node.body.split(/(?<=[.!?])\s/)[0] ?? ''
}

function formatDate(ts: number | null): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  return `${d.getFullYear()} / ${String(d.getMonth() + 1).padStart(2, '0')} / ${String(d.getDate()).padStart(2, '0')}`
}

export default function AgentPanel({
  nodes,
  running,
  steps,
  error,
  onRun,
  onSelect,
}: {
  nodes: AgentNode[]
  running: boolean
  steps: TraceStep[]
  error: string | null
  onRun: () => void
  onSelect: (id: string) => void
}) {
  // 轨迹每多一步或多一行，就滚到最底下，让最新的一步一直露在眼前。
  // 跑完 History 多一张卡片，轨迹区会变矮，也要再滚一次
  const traceAreaRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const area = traceAreaRef.current
    if (area) area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' })
  }, [steps, error, nodes.length])

  return (
    <div className="agent_panel">
      {/* 上半部分固定不动：标题和 History 卡片。卡片多了在自己的区域里滚 */}
      <div className="agent_panel_top">
        <div className="agent_panel_title">Kando Agent</div>
        <section className="agent_section agent_history">
          <div className="agent_section_label">History · {nodes.length}</div>
          {nodes.length === 0 ? (
            <div className="agent_empty">Nothing yet. Run the Agent to bring back something new for this theme.</div>
          ) : (
            <div className="agent_cards">
              {nodes.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="agent_card"
                  onClick={() => onSelect(String(n.id))}
                >
                  {n.preview_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img className="agent_card_img" src={n.preview_url} alt={n.title} />
                  ) : (
                    <div className="agent_card_img agent_card_img_empty">✦</div>
                  )}
                  <div className="agent_card_text">
                    <div className="agent_card_title">{n.title}</div>
                    <div className="agent_card_summary">{cardSummary(n)}</div>
                    <div className="agent_card_date">{formatDate(n.created_at)}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 下半部分是推理轨迹：新的一步从底部长出来，旧的往上走，走到 History 下沿就被盖住 */}
      <div className="agent_trace_area" ref={traceAreaRef}>
        {steps.length > 0 && (
          <section className="agent_section">
            <div className="agent_section_label">{running ? 'Thinking' : 'Last run'}</div>
            <TraceView steps={steps} />
            {error && <div className="agent_error">{error}</div>}
          </section>
        )}
      </div>

      <div className="agent_panel_footer">
        <button type="button" className="agent_run" onClick={onRun} disabled={running}>
          {running ? <span className="agent_run_spinner" /> : <span className="agent_run_star">✦</span>}
          <span>{running ? 'Running…' : 'Run Agent'}</span>
        </button>
      </div>
    </div>
  )
}
