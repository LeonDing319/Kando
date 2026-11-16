'use client'

import { useCallback, useEffect, useState } from 'react'
import type { MediaItem } from '@/components/mindspace/infinite-canvas/types'
import { DWELL_MS, track } from '@/lib/track'

const ENTER_BG_PARAMS = { speed: 0, groundOffset: 5 }
const TRANSITION_MS = 600
const BG_INSTANT_MS = 1
const PANEL_WIDTH = 600

const MATERIAL_OPEN_EVENT = 'kando:material-open'
const MINDSPACE_TOGGLE_EVENT = 'kando:mindspace-toggle'
const BG_PARAMS_EVENT = 'kando:bg-params'
const DETAIL_TOGGLE_EVENT = 'kando:detail-toggle'

export default function MaterialDetail() {
  const [material, setMaterial] = useState<MediaItem | null>(null)
  const [visible, setVisible] = useState(false)

  const handleClose = useCallback(() => {
    setVisible(false)
    window.dispatchEvent(
      new CustomEvent(MINDSPACE_TOGGLE_EVENT, { detail: { hidden: false } }),
    )
    window.dispatchEvent(
      new CustomEvent(DETAIL_TOGGLE_EVENT, { detail: { open: false } }),
    )
    window.dispatchEvent(
      new CustomEvent(BG_PARAMS_EVENT, {
        detail: { target: 'reset', duration: BG_INSTANT_MS },
      }),
    )
    setTimeout(() => setMaterial(null), TRANSITION_MS)
  }, [])

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<MediaItem>).detail
      if (!detail) return
      setMaterial(detail)
      window.dispatchEvent(
        new CustomEvent(MINDSPACE_TOGGLE_EVENT, { detail: { hidden: true } }),
      )
      window.dispatchEvent(
        new CustomEvent(DETAIL_TOGGLE_EVENT, { detail: { open: true } }),
      )
      window.dispatchEvent(
        new CustomEvent(BG_PARAMS_EVENT, {
          detail: { target: ENTER_BG_PARAMS, duration: BG_INSTANT_MS },
        }),
      )
      requestAnimationFrame(() => setVisible(true))
    }
    window.addEventListener(MATERIAL_OPEN_EVENT, onOpen)
    return () => window.removeEventListener(MATERIAL_OPEN_EVENT, onOpen)
  }, [])

  useEffect(() => {
    if (!material) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose()
    }
    // a pinch in fluid mode goes back to mindspace
    const onBack = () => handleClose()
    window.addEventListener('keydown', onKey)
    window.addEventListener('kando-hand-back', onBack)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('kando-hand-back', onBack)
    }
  }, [material, handleClose])

  // 在 Mindspace 里盯着一张图看够 5 秒，给它所在的主题记一次「停留」
  useEffect(() => {
    if (!material?.theme_id || material.id == null) return
    const timer = setTimeout(() => track(material.theme_id!, 'dwell', material.id), DWELL_MS)
    return () => clearTimeout(timer)
  }, [material])

  if (!material) return null

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 30,
        opacity: visible ? 1 : 0,
        transition: `opacity ${TRANSITION_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: '60px 24px 80px',
      }}
    >
      <button
        type="button"
        onClick={handleClose}
        aria-label="Close"
        style={{
          position: 'fixed',
          top: 20,
          right: 24,
          width: 36,
          height: 36,
          borderRadius: 18,
          background: 'rgba(20, 20, 30, 0.5)',
          backdropFilter: 'blur(12px) saturate(180%)',
          WebkitBackdropFilter: 'blur(12px) saturate(180%)',
          border: '1px solid rgba(255, 255, 255, 0.18)',
          color: '#fff',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 31,
        }}
      >
        <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
          <line x1="3" y1="3" x2="11" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <line x1="11" y1="3" x2="3" y2="11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>

      <img
        src={material.url}
        alt={material.title || ''}
        style={{
          width: PANEL_WIDTH,
          maxWidth: '90vw',
          height: 'auto',
          borderRadius: 12,
          marginBottom: 32,
          display: 'block',
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.45)',
        }}
      />

      {material.title ? (
        <h1
          style={{
            width: PANEL_WIDTH,
            maxWidth: '90vw',
            margin: '0 0 20px',
            fontSize: 30,
            fontWeight: 400,
            color: 'rgba(255, 255, 255, 0.95)',
            textAlign: 'center',
            letterSpacing: '0.01em',
            lineHeight: 1.3,
          }}
        >
          {material.title}
        </h1>
      ) : null}

      {material.body ? (
        <div
          style={{
            width: PANEL_WIDTH,
            maxWidth: '90vw',
            fontSize: 15,
            lineHeight: 1.75,
            color: 'rgba(255, 255, 255, 0.78)',
            whiteSpace: 'pre-wrap',
            textAlign: 'left',
          }}
        >
          {material.body}
        </div>
      ) : null}
    </div>
  )
}
