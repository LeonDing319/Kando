'use client'

import { usePathname } from 'next/navigation'
import { InfiniteCanvas } from './infinite-canvas'
import type { MediaItem } from './infinite-canvas/types'

const SHOW_PATHS = new Set(['/', '/upload'])

export default function MindspaceLayer({ media }: { media: MediaItem[] }) {
  const pathname = usePathname()
  if (!SHOW_PATHS.has(pathname)) return null
  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 4 }}>
      <InfiniteCanvas media={media} />
    </div>
  )
}
