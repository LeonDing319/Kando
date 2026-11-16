'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import ThemeGraph3D from './ThemeGraph3D'
import AgentPanel, { TraceView, type AgentNode, type TraceStep } from './AgentPanel'
import { playChime } from './chime'
import { DWELL_MS, track } from '@/lib/track'

type Material = {
  id: number | string
  url: string
  type: string | null
  preview_url: string | null
  title: string
  body: string
  source: string
  created_at: number | null
  trace: TraceStep[] | null
}

type GraphLink = {
  source: string
  target: string
  similarity: number
}

type GraphData = {
  nodes: Material[]
  links: GraphLink[]
}

// 右侧信息栏默认占弹窗宽度的三分之一（弹窗宽是屏幕的 80%）
const PANEL_WIDTH_RATIO = 1 / 3
const PANEL_WIDTH_MIN = 260
const PANEL_WIDTH_MAX_RATIO = 0.7
const BACKEND_URL = 'http://127.0.0.1:8000'

function formatDate(ts: number | null): string {
  if (!ts) return ''
  const d = new Date(ts * 1000)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y} / ${m} / ${day}`
}

export default function ThemeGraphCard({
  themeId,
  themeName,
  themeCreatedAt,
  initialSelectedId,
  onClose,
}: {
  themeId: number
  themeName: string
  themeCreatedAt: number
  // 打开时直接选中的节点（从 Agent 页中间的 Complete 点进来时用）
  initialSelectedId?: string
  onClose: () => void
}) {
  const [data, setData] = useState<GraphData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? null)
  const [panelWidth, setPanelWidth] = useState(() =>
    Math.max(PANEL_WIDTH_MIN, window.innerWidth * 0.8 * PANEL_WIDTH_RATIO),
  )
  const [resizing, setResizing] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [reloadCounter, setReloadCounter] = useState(0)
  const [deleting, setDeleting] = useState(false)
  // Agent 面板：是否打开、是否正在跑、这一轮的推理轨迹、出错信息
  const [agentOpen, setAgentOpen] = useState(false)
  const [agentRunning, setAgentRunning] = useState(false)
  const [agentSteps, setAgentSteps] = useState<TraceStep[]>([])
  const [agentError, setAgentError] = useState<string | null>(null)


  const bodyRef = useRef<HTMLDivElement>(null)
  const resizingRef = useRef(false)
  const lastResetIdRef = useRef<string | null>(null)
  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let cancelled = false
    fetch(`${BACKEND_URL}/themes/${themeId}/graph`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json() as Promise<GraphData>
      })
      .then((d) => {
        if (!cancelled) setData(d)
      })
      .catch((e) => {
        if (!cancelled) setError(String(e))
      })
    return () => {
      cancelled = true
    }
  }, [themeId, reloadCounter])

  const graphNodes = useMemo(
    () => (data?.nodes ?? []).map((n) => ({
      id: String(n.id),
      type: n.type,
      preview_url: n.preview_url,
      title: n.title,
    })),
    [data],
  )
  const graphEdges = data?.links ?? []

  // 这个主题里 Agent 带回的节点，新的排前面
  const agentNodes: AgentNode[] = useMemo(
    () => (data?.nodes ?? [])
      .filter((n) => n.type === 'agent_expansion')
      .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0)),
    [data],
  )

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!resizingRef.current || !bodyRef.current) return
      const rect = bodyRef.current.getBoundingClientRect()
      const next = rect.right - e.clientX
      const max = rect.width * PANEL_WIDTH_MAX_RATIO
      setPanelWidth(Math.max(PANEL_WIDTH_MIN, Math.min(max, next)))
    }
    const onUp = () => {
      if (resizingRef.current) {
        resizingRef.current = false
        setResizing(false)
      }
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

  const handleDividerDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    resizingRef.current = true
    setResizing(true)
  }

  const selectedNode = useMemo(() => {
    if (!selectedId || !data) return null
    return data.nodes.find((n) => String(n.id) === selectedId) ?? null
  }, [selectedId, data])

  // 上报用户动作，Proactive 用来算这个主题的热度：
  // 进入主题记一次；点开 Agent 带回的节点记一次；盯着一张自己的图看够 5 秒记一次
  useEffect(() => {
    track(themeId, 'enter')
  }, [themeId])
  const selectedNodeId = selectedNode?.id
  const selectedNodeType = selectedNode?.type
  useEffect(() => {
    if (selectedNodeId == null) return
    if (selectedNodeType === 'agent_expansion') {
      track(themeId, 'open_node', selectedNodeId)
      return
    }
    const timer = setTimeout(() => track(themeId, 'dwell', selectedNodeId), DWELL_MS)
    return () => clearTimeout(timer)
  }, [themeId, selectedNodeId, selectedNodeType])

  useEffect(() => {
    if (selectedNode && lastResetIdRef.current !== String(selectedNode.id)) {
      setDraftTitle(selectedNode.title || '')
      setDraftBody(selectedNode.body || '')
      setSaved(false)
      lastResetIdRef.current = String(selectedNode.id)
    } else if (!selectedNode) {
      lastResetIdRef.current = null
    }
  }, [selectedNode])

  // 正文框高度跟着文字走。详情栏是从 0 宽慢慢展开的，宽度一变就重新量一次，
  // 不然在窄的时候量出的高度偏高，正文和下面的来源链接之间会空出一大段
  useEffect(() => {
    const ta = bodyTextareaRef.current
    if (!ta) return
    const fit = () => {
      ta.style.height = 'auto'
      ta.style.height = `${ta.scrollHeight}px`
    }
    fit()
    const panel = ta.parentElement
    if (!panel) return
    const observer = new ResizeObserver(fit)
    observer.observe(panel)
    return () => observer.disconnect()
  }, [draftBody, selectedNode])

  const originalTitle = selectedNode?.title || ''
  const originalBody = selectedNode?.body || ''
  const dirty = !!selectedNode && (draftTitle !== originalTitle || draftBody !== originalBody)

  const handleSave = async () => {
    if (!selectedNode || !dirty || saving) return
    setSaving(true)
    try {
      const res = await fetch(`${BACKEND_URL}/materials/${selectedNode.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: draftTitle, body: draftBody }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setData((prev) => prev ? {
        ...prev,
        nodes: prev.nodes.map((n) =>
          String(n.id) === String(selectedNode.id)
            ? { ...n, title: draftTitle, body: draftBody }
            : n,
        ),
      } : prev)
      window.dispatchEvent(new CustomEvent('kando:media-changed'))
      setSaved(true)
      setTimeout(() => setSaved(false), 1500)
    } catch (e) {
      console.error('Save failed:', e)
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!selectedNode || deleting) return
    if (!window.confirm('Delete this node? This cannot be undone.')) return
    setDeleting(true)
    try {
      const res = await fetch(`${BACKEND_URL}/materials/${selectedNode.id}`, {
        method: 'DELETE',
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setSelectedId(null)
      setReloadCounter((c) => c + 1)
      window.dispatchEvent(new CustomEvent('kando:media-changed'))
    } catch (e) {
      console.error('Delete failed:', e)
    } finally {
      setDeleting(false)
    }
  }

  // 跑一轮 Agent：后端边跑边推，每行一个 JSON。step 按编号更新轨迹，node 是带回的新节点
  const runAgent = async () => {
    if (agentRunning) return
    setAgentRunning(true)
    setAgentSteps([])
    setAgentError(null)
    try {
      const res = await fetch(`${BACKEND_URL}/themes/${themeId}/agent/run`, { method: 'POST' })
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          const event = JSON.parse(line)
          if (event.type === 'step') {
            const step = event as TraceStep
            setAgentSteps((prev) => {
              const next = prev.filter((p) => p.id !== step.id)
              next.push(step)
              return next.sort((a, b) => a.id - b.id)
            })
          } else if (event.type === 'node') {
            playChime()
            setReloadCounter((c) => c + 1)
            window.dispatchEvent(new CustomEvent('kando:media-changed'))
          } else if (event.type === 'error') {
            setAgentError(event.message)
          }
        }
      }
    } catch (e) {
      setAgentError(String(e))
    } finally {
      setAgentRunning(false)
    }
  }

  // 右边栏一次只显示一个：选中了节点就是详情栏，否则 Agent 面板打开时是 Agent 面板
  const panelOpen = !!selectedNode || agentOpen

  // Agent 按钮：已经在看节点详情时，点它回到 Agent 面板；否则开关面板
  const handleAgentButton = () => {
    if (selectedNode) {
      setSelectedId(null)
      setAgentOpen(true)
    } else {
      setAgentOpen((open) => !open)
    }
  }

  // 关闭一层一层退：先收起节点详情，再收起 Agent 面板，最后关掉整个弹窗
  const handleClose = () => {
    if (selectedId) setSelectedId(null)
    else if (agentOpen) setAgentOpen(false)
    else onClose()
  }

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) handleClose()
  }

  // 弹窗直接挂到页面最外层：主题页外层有渐显动画，会让玻璃的模糊失效
  return createPortal(
    <div className="graphcard_overlay" onClick={handleBackdropClick}>
      <div
        className="graphcard_card"
        role="dialog"
        aria-label={themeName}
        style={{
          backdropFilter: 'blur(22px) saturate(100%)',
          WebkitBackdropFilter: 'blur(22px) saturate(100%)',
        }}
      >
        <button
          type="button"
          className="graphcard_close"
          onClick={handleClose}
          aria-label={selectedId ? 'Back' : 'Close'}
        >
          {/* 打开了某个节点时显示回退箭头，点了收起详情回到图谱；否则是叉 */}
          {selectedId ? (
            <svg width="18" height="18" viewBox="0 0 14 14" fill="none">
              <polyline points="8.5,3 4.5,7 8.5,11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          ) : (
            <svg width="18" height="18" viewBox="0 0 14 14" fill="none">
              <line x1="3" y1="3" x2="11" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <line x1="11" y1="3" x2="3" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          )}
        </button>

        <div className="graphcard_title">{themeName}</div>

        <div className="graphcard_body" ref={bodyRef}>
          <div
            className={
              `graphcard_graph${resizing ? ' resizing' : ''}`
            }
            style={{
              transform: panelOpen
                ? `translateX(-${panelWidth / 2}px)`
                : 'translateX(0)',
            }}
          >
            {!data && !error && (
              <div className="graphcard_loading">Building graph…</div>
            )}
            {error && (
              <div className="graphcard_loading">Failed to load.</div>
            )}
            {data && (
              <ThemeGraph3D
                nodes={graphNodes}
                edges={graphEdges}
                selectedId={selectedId}
                onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
                onBackgroundClick={() => setSelectedId(null)}
              />
            )}
          </div>

          {panelOpen && (
            <div
              className={
                resizing ? 'graphcard_divider dragging' : 'graphcard_divider'
              }
              style={{ right: panelWidth }}
              onMouseDown={handleDividerDown}
            >
              <div className="graphcard_divider_handle" />
            </div>
          )}

          <aside
            className={`graphcard_detail${resizing ? ' resizing' : ''}`}
            style={{ width: selectedNode ? panelWidth : 0 }}
            aria-hidden={!selectedNode}
          >
            {selectedNode && (
              <div
                className="graphcard_detail_inner"
                style={{
                  width: '100%',
                  height: '100%',
                  boxSizing: 'border-box',
                  minHeight: 0,
                  overflowY: 'auto',
                  overscrollBehavior: 'contain',
                }}
              >
                {selectedNode.preview_url && (
                  <img
                    className="graphcard_detail_img"
                    src={selectedNode.preview_url}
                    alt={selectedNode.title}
                  />
                )}
                <input
                  className="graphcard_detail_title"
                  spellCheck={false}
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="untitled"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    borderBottom: '1px solid rgba(255,255,255,0.15)',
                    color: 'inherit',
                    fontFamily: 'inherit',
                    width: '100%',
                    padding: '4px 0',
                    outline: 'none',
                  }}
                />
                <div className="graphcard_detail_date">
                  {formatDate(themeCreatedAt)}
                </div>
                <textarea
                  ref={bodyTextareaRef}
                  className="graphcard_detail_body"
                  spellCheck={false}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  placeholder="Add your thoughts..."
                  rows={1}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'inherit',
                    fontFamily: 'inherit',
                    width: '100%',
                    padding: '8px 0',
                    outline: 'none',
                    resize: 'none',
                    overflow: 'hidden',
                    boxSizing: 'border-box',
                    lineHeight: 1.75,
                    flexShrink: 0,
                  }}
                />
                {selectedNode.source && (
                  <a
                    className="graphcard_detail_source"
                    href={selectedNode.source}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Source · {new URL(selectedNode.source).hostname.replace(/^www\./, '')}
                  </a>
                )}
                {selectedNode.trace && (
                  <details className="graphcard_detail_trace">
                    <summary>How the Agent found this</summary>
                    <TraceView steps={selectedNode.trace} />
                  </details>
                )}
                {dirty && (
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving}
                    style={{
                      marginTop: 12,
                      padding: '8px 18px',
                      background: '#f6c453',
                      border: 'none',
                      borderRadius: 8,
                      color: '#1a1a1a',
                      cursor: saving ? 'not-allowed' : 'pointer',
                      opacity: saving ? 0.6 : 1,
                      fontWeight: 500,
                      alignSelf: 'flex-start',
                    }}
                  >
                    {saving ? 'Saving…' : 'Save'}
                  </button>
                )}
                {saved && (
                  <div
                    style={{
                      marginTop: 12,
                      color: '#7dd87d',
                      fontSize: 13,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      alignSelf: 'flex-start',
                    }}
                  >
                    <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                      <path
                        d="M3 7l3 3 5-6"
                        stroke="#7dd87d"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    Saved
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={deleting}
                  style={{
                    marginTop: 40,
                    padding: '8px 18px',
                    background: 'transparent',
                    border: '1px solid rgba(239, 68, 68, 0.5)',
                    borderRadius: 8,
                    color: '#ef6868',
                    fontSize: 13,
                    cursor: deleting ? 'not-allowed' : 'pointer',
                    opacity: deleting ? 0.6 : 1,
                    alignSelf: 'flex-start',
                    transition: 'background 0.18s, color 0.18s, border-color 0.18s',
                  }}
                  onMouseEnter={(e) => {
                    if (deleting) return
                    e.currentTarget.style.background = 'rgba(239, 68, 68, 0.12)'
                    e.currentTarget.style.color = '#ff8888'
                    e.currentTarget.style.borderColor = 'rgba(239, 68, 68, 0.8)'
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = 'transparent'
                    e.currentTarget.style.color = '#ef6868'
                    e.currentTarget.style.borderColor = 'rgba(239, 68, 68, 0.5)'
                  }}
                >
                  {deleting ? 'Deleting…' : 'Delete this node'}
                </button>
              </div>
            )}
          </aside>

          <aside
            className={`graphcard_detail${resizing ? ' resizing' : ''}`}
            style={{ width: agentOpen && !selectedNode ? panelWidth : 0 }}
            aria-hidden={!(agentOpen && !selectedNode)}
          >
            {agentOpen && !selectedNode && (
              <AgentPanel
                nodes={agentNodes}
                running={agentRunning}
                steps={agentSteps}
                error={agentError}
                onRun={runAgent}
                onSelect={(id) => setSelectedId(id)}
                themeName={themeName}
              />
            )}
          </aside>
        </div>
        {/* Agent 按钮：放在水晶球区域的右下角，详情栏打开时跟着往左让出栏宽。
            磨砂要写在行内样式里，写在 class 里背景近乎透明时浏览器会省掉不画 */}
        {/* Agent 面板打开时这颗按钮藏起来，入口换成面板右下角的 Run Agent */}
        {!(agentOpen && !selectedNode) && (
        <button
          type="button"
          className="graphcard_inspire"
          onClick={handleAgentButton}
          style={{
            right: panelOpen ? panelWidth + 28 : 28,
            backdropFilter: 'blur(22px) saturate(100%)',
            WebkitBackdropFilter: 'blur(22px) saturate(100%)',
          }}
        >
          {agentRunning ? <span className="graphcard_inspire_spinner" /> : (
            <span className="graphcard_inspire_icon">✦</span>
          )}
          <span>Agent</span>
        </button>
        )}
      </div>
    </div>,
    document.body,
  )
}
