'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { InfiniteCanvas } from './infinite-canvas'
import type { MediaItem } from './infinite-canvas/types'

const SHOW_PATHS = new Set(['/'])
const MEDIA_CHANGED_EVENT = 'kando:media-changed'
const TOGGLE_EVENT = 'kando:mindspace-toggle'

export default function MindspaceLayer() {
  const pathname = usePathname()
  const [media, setMedia] = useState<MediaItem[]>([])
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await fetch('/api/media', { cache: 'no-store' })
        if (!res.ok) return
        const data: MediaItem[] = await res.json()
        if (!cancelled) setMedia(data)
      } catch {
        // 网络抖动忽略，下次事件触发再拉
      }
    }
    load()
    const onChanged = () => load()
    const onToggle = (e: Event) => {
      const detail = (e as CustomEvent<{ hidden: boolean }>).detail
      setHidden(!!detail?.hidden)
    }
    window.addEventListener(MEDIA_CHANGED_EVENT, onChanged)
    window.addEventListener(TOGGLE_EVENT, onToggle)
    return () => {
      cancelled = true
      window.removeEventListener(MEDIA_CHANGED_EVENT, onChanged)
      window.removeEventListener(TOGGLE_EVENT, onToggle)
    }
  }, [])

  const visible = SHOW_PATHS.has(pathname) && !hidden

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 4,
        visibility: visible ? 'visible' : 'hidden',
        pointerEvents: visible ? 'auto' : 'none',
      }}
      aria-hidden={!visible}
    >
      <InfiniteCanvas media={media} />
    </div>
  )
}
