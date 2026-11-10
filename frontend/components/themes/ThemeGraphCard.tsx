'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3-force'

type Material = {
  id: number | string
  url: string
  type: string | null
  preview_url: string | null
  title: string
  body: string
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

type SimNode = SimulationNodeDatum & {
  id: string
  type: string | null
  preview_url: string | null
  title: string
  body: string
}

function nodeHue(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return Math.abs(h) % 360
}

const EXPAND_STAGES: { delay: number; text: string }[] = [
  { delay: 0, text: 'Reading context…' },
  { delay: 4000, text: 'Analyzing the gap…' },
  { delay: 9000, text: 'Searching the web…' },
  { delay: 28000, text: 'Generating new perspective…' },
]

type SimLink = SimulationLinkDatum<SimNode>

const NODE_RADIUS = 28
const PANEL_WIDTH_DEFAULT = 380
const PANEL_WIDTH_MIN = 260
const PANEL_WIDTH_MAX_RATIO = 0.7
const VIEW_W = 1200
const VIEW_H = 800
const CLICK_THRESHOLD = 5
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
  onClose,
}: {
  themeId: number
  themeName: string
  themeCreatedAt: number
  onClose: () => void
}) {
  const [data, setData] = useState<GraphData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [nodes, setNodes] = useState<SimNode[]>([])
  const [links, setLinks] = useState<SimLink[]>([])
  const [panelWidth, setPanelWidth] = useState(PANEL_WIDTH_DEFAULT)
  const [resizing, setResizing] = useState(false)
  const [draftTitle, setDraftTitle] = useState('')
  const [draftBody, setDraftBody] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [expanding, setExpanding] = useState(false)
  const [stageText, setStageText] = useState('')
  const [reloadCounter, setReloadCounter] = useState(0)
  const [deleting, setDeleting] = useState(false)
  const stageTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])

  const svgRef = useRef<SVGSVGElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null)
  const nodesArrayRef = useRef<SimNode[]>([])
  const draggingIdRef = useRef<string | null>(null)
  const downPosRef = useRef<{ x: number; y: number } | null>(null)
  const movedRef = useRef(false)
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

  useEffect(() => {
    if (!data) return

    const validNodeIds = new Set(data.nodes.map((n) => String(n.id)))
    const initial: SimNode[] = data.nodes.map((n, i) => {
      const angle = (i / data.nodes.length) * Math.PI * 2
      return {
        id: String(n.id),
        type: n.type,
        preview_url: n.preview_url,
        title: n.title,
        body: n.body,
        x: VIEW_W / 2 + Math.cos(angle) * 120,
        y: VIEW_H / 2 + Math.sin(angle) * 120,
      }
    })
    const nodeById = new Map(initial.map((n) => [n.id, n]))
    const simLinks: SimLink[] = data.links
      .filter(
        (l) => validNodeIds.has(l.source) && validNodeIds.has(l.target),
      )
      .map((l) => ({
        source: nodeById.get(l.source)!,
        target: nodeById.get(l.target)!,
      }))

    nodesArrayRef.current = initial

    const sim = forceSimulation<SimNode>(initial)
      .force('charge', forceManyBody().strength(-260))
      .force('center', forceCenter(VIEW_W / 2, VIEW_H / 2).strength(0.45))
      .force('x', forceX(VIEW_W / 2).strength(0.12))
      .force('y', forceY(VIEW_H / 2).strength(0.12))
      .force(
        'link',
        forceLink<SimNode, SimLink>(simLinks)
          .id((d) => d.id)
          .distance(115)
          .strength(0.8),
      )
      .force('collide', forceCollide<SimNode>(NODE_RADIUS + 4).iterations(2))
      .velocityDecay(0.25)
      .alpha(1)
      .alphaDecay(0.025)
      .alphaTarget(0.04)
      .on('tick', () => {
        if (!draggingIdRef.current && initial.length > 0) {
          let cx = 0
          let cy = 0
          for (const n of initial) {
            cx += n.x ?? 0
            cy += n.y ?? 0
          }
          cx /= initial.length
          cy /= initial.length
          const ox = VIEW_W / 2 - cx
          const oy = VIEW_H / 2 - cy
          for (const n of initial) {
            if (n.x !== undefined) n.x += ox
            if (n.y !== undefined) n.y += oy
          }
        }
        for (const n of initial) {
          if (n.x === undefined || n.y === undefined) continue
          n.x = Math.max(NODE_RADIUS + 8, Math.min(VIEW_W - NODE_RADIUS - 8, n.x))
          n.y = Math.max(NODE_RADIUS + 8, Math.min(VIEW_H - NODE_RADIUS - 8, n.y))
        }
        setNodes([...initial])
        setLinks([...simLinks])
      })

    simRef.current = sim
    return () => {
      sim.stop()
      simRef.current = null
    }
  }, [data])

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const id = draggingIdRef.current
      if (!id || !svgRef.current || !simRef.current) return
      const rect = svgRef.current.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return

      if (downPosRef.current) {
        const dx = e.clientX - downPosRef.current.x
        const dy = e.clientY - downPosRef.current.y
        if (dx * dx + dy * dy > CLICK_THRESHOLD * CLICK_THRESHOLD) {
          movedRef.current = true
        }
      }

      const x = ((e.clientX - rect.left) / rect.width) * VIEW_W
      const y = ((e.clientY - rect.top) / rect.height) * VIEW_H
      const node = nodesArrayRef.current.find((n) => n.id === id)
      if (node) {
        node.fx = x
        node.fy = y
      }
    }
    const onUp = (e: MouseEvent) => {
      const id = draggingIdRef.current
      if (!id) return
      const node = nodesArrayRef.current.find((n) => n.id === id)
      if (node) {
        node.fx = null
        node.fy = null
      }
      simRef.current?.alphaTarget(0)

      if (!movedRef.current) {
        setSelectedId((cur) => (cur === id ? null : id))
      } else {
        simRef.current?.alphaTarget(0.04).alpha(0.6).restart()
      }
      void e

      draggingIdRef.current = null
      downPosRef.current = null
      movedRef.current = false
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [])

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

  useEffect(() => {
    const ta = bodyTextareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${ta.scrollHeight}px`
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

  const handleExpand = async () => {
    if (expanding) return
    setExpanding(true)
    setStageText('')

    const timers: ReturnType<typeof setTimeout>[] = []
    for (const stage of EXPAND_STAGES) {
      timers.push(setTimeout(() => setStageText(stage.text), stage.delay))
    }
    stageTimersRef.current = timers

    try {
      const res = await fetch(`${BACKEND_URL}/themes/${themeId}/expand`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      await res.json()
      setReloadCounter((c) => c + 1)
      window.dispatchEvent(new CustomEvent('kando:media-changed'))
    } catch (e) {
      console.error('Expand failed:', e)
    } finally {
      timers.forEach((t) => clearTimeout(t))
      stageTimersRef.current = []
      setExpanding(false)
      setStageText('')
    }
  }

  useEffect(() => {
    return () => {
      stageTimersRef.current.forEach((t) => clearTimeout(t))
    }
  }, [])

  void PANEL_WIDTH_DEFAULT

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) onClose()
  }

  const handleSvgBackgroundClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (e.target === e.currentTarget) setSelectedId(null)
  }

  const handleNodeMouseDown = (
    e: React.MouseEvent<SVGGElement>,
    n: SimNode,
  ) => {
    e.stopPropagation()
    draggingIdRef.current = n.id
    downPosRef.current = { x: e.clientX, y: e.clientY }
    movedRef.current = false
    if (n.x !== undefined) n.fx = n.x
    if (n.y !== undefined) n.fy = n.y
    simRef.current?.alphaTarget(0.3).restart()
  }

  return (
    <div className="graphcard_overlay" onClick={handleBackdropClick}>
      <div className="graphcard_card" role="dialog" aria-label={themeName}>
        <button
          type="button"
          className="graphcard_close"
          onClick={onClose}
          aria-label="Close"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <line x1="3" y1="3" x2="11" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <line x1="11" y1="3" x2="3" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>

        <div className="graphcard_title">{themeName}</div>

        <div className="graphcard_body" ref={bodyRef}>
          <div
            className={
              `graphcard_graph${resizing ? ' resizing' : ''}`
            }
            style={{
              transform: selectedNode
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
              <svg
                ref={svgRef}
                className="graphcard_svg"
                width="100%"
                height="100%"
                viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
                preserveAspectRatio="xMidYMid meet"
                onClick={handleSvgBackgroundClick}
              >
                <defs>
                  {nodes.map((n) => (
                    <clipPath key={n.id} id={`clip-${n.id}`}>
                      <circle r={NODE_RADIUS} cx={0} cy={0} />
                    </clipPath>
                  ))}
                  {nodes
                    .filter((n) => n.type === 'agent_expansion')
                    .map((n) => {
                      const hue = nodeHue(n.id)
                      return (
                        <linearGradient
                          key={`grad-${n.id}`}
                          id={`grad-${n.id}`}
                          x1="0%"
                          y1="0%"
                          x2="100%"
                          y2="100%"
                        >
                          <stop offset="0%" stopColor={`hsl(${hue}, 82%, 68%)`} />
                          <stop
                            offset="100%"
                            stopColor={`hsl(${(hue + 55) % 360}, 78%, 52%)`}
                          />
                        </linearGradient>
                      )
                    })}
                </defs>

                <g>
                  {links.map((l, i) => {
                    const s = l.source as SimNode
                    const t = l.target as SimNode
                    if (
                      s.x === undefined || s.y === undefined ||
                      t.x === undefined || t.y === undefined
                    ) return null
                    return (
                      <line
                        key={i}
                        x1={s.x}
                        y1={s.y}
                        x2={t.x}
                        y2={t.y}
                        stroke="rgba(255,255,255,0.28)"
                        strokeWidth={1}
                      />
                    )
                  })}
                </g>

                <g>
                  {nodes.map((n) => {
                    if (n.x === undefined || n.y === undefined) return null
                    const isSelected = selectedId === n.id
                    return (
                      <g
                        key={n.id}
                        transform={`translate(${n.x}, ${n.y})`}
                        style={{ cursor: 'grab' }}
                        onMouseDown={(e) => handleNodeMouseDown(e, n)}
                      >
                        {n.type === 'agent_expansion' ? (
                          <circle
                            r={NODE_RADIUS}
                            fill={`url(#grad-${n.id})`}
                            clipPath={`url(#clip-${n.id})`}
                          />
                        ) : n.preview_url ? (
                          <image
                            href={n.preview_url}
                            x={-NODE_RADIUS}
                            y={-NODE_RADIUS}
                            width={NODE_RADIUS * 2}
                            height={NODE_RADIUS * 2}
                            preserveAspectRatio="xMidYMid slice"
                            clipPath={`url(#clip-${n.id})`}
                          />
                        ) : null}
                        <circle
                          r={NODE_RADIUS}
                          fill="none"
                          stroke={isSelected ? '#f6c453' : 'rgba(255,255,255,0.45)'}
                          strokeWidth={isSelected ? 2 : 1}
                        />
                      </g>
                    )
                  })}
                </g>
              </svg>
            )}
          </div>

          {selectedNode && (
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
                  value={draftTitle}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  placeholder="untitled"
                  style={{
                    background: 'transparent',
                    border: 'none',
                    borderBottom: '1px solid rgba(255,255,255,0.15)',
                    color: 'inherit',
                    font: 'inherit',
                    fontSize: 'inherit',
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
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  placeholder="Add your thoughts..."
                  rows={1}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    color: 'inherit',
                    font: 'inherit',
                    width: '100%',
                    padding: '8px 0',
                    outline: 'none',
                    resize: 'none',
                    overflow: 'hidden',
                    boxSizing: 'border-box',
                    lineHeight: 1.6,
                    flexShrink: 0,
                  }}
                />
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
        </div>
        <button
          type="button"
          className="graphcard_inspire"
          onClick={handleExpand}
          disabled={expanding}
        >
          {expanding ? (
            <>
              <span className="graphcard_inspire_spinner" />
              <span>{stageText || EXPAND_STAGES[0].text}</span>
            </>
          ) : (
            <>
              <span className="graphcard_inspire_icon">✨</span>
              <span>Inspiration</span>
            </>
          )}
        </button>
      </div>
    </div>
  )
}
