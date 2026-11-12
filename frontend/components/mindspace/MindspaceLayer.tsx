'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { InfiniteCanvas } from './infinite-canvas'
import type { MediaItem } from './infinite-canvas/types'

const SHOW_PATHS = new Set(['/'])
const MEDIA_CHANGED_EVENT = 'kando:media-changed'

export default function MindspaceLayer() {
  const pathname = usePathname()
  const [media, setMedia] = useState<MediaItem[]>([])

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
    window.addEventListener(MEDIA_CHANGED_EVENT, onChanged)
    return () => {
      cancelled = true
      window.removeEventListener(MEDIA_CHANGED_EVENT, onChanged)
    }
  }, [])

  const visible = SHOW_PATHS.has(pathname)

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
