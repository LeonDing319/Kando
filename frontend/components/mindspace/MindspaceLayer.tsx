'use client'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { InfiniteCanvas } from './infinite-canvas'
import type { MediaItem } from './infinite-canvas/types'

const SHOW_PATHS = new Set(['/'])
const MEDIA_CHANGED_EVENT = 'kando:media-changed'
// 点开一张图看详情时，把卡片整层藏起来，只留这张图和背景；关掉详情再显示
const TOGGLE_EVENT = 'kando:mindspace-toggle'
// 从别的页面切回 Mindspace 时，悬浮卡片这一层先藏 3 秒，再用 3 秒从透明慢慢浮现
const RETURN_DELAY_MS = 3000
const RETURN_FADE_MS = 3000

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
    const onToggle = (e: Event) => setHidden(!!(e as CustomEvent<{ hidden: boolean }>).detail?.hidden)
    window.addEventListener(MEDIA_CHANGED_EVENT, onChanged)
    window.addEventListener(TOGGLE_EVENT, onToggle)
    return () => {
      cancelled = true
      window.removeEventListener(MEDIA_CHANGED_EVENT, onChanged)
      window.removeEventListener(TOGGLE_EVENT, onToggle)
    }
  }, [])

  const visible = SHOW_PATHS.has(pathname) && !hidden

  // 从别的页面切回来时，先把卡片层瞬间设成透明，等 RETURN_DELAY_MS 后再用 RETURN_FADE_MS 慢慢变回不透明。
  // 直接改这一层的样式，不经过 React 状态；第一次打开网页时有自己的入场动画，不走这里
  const onRoute = SHOW_PATHS.has(pathname)
  const layerRef = useRef<HTMLDivElement>(null)
  const firstRoute = useRef(true)
  useEffect(() => {
    if (firstRoute.current) {
      firstRoute.current = false
      return
    }
    const el = layerRef.current
    if (!onRoute || !el) return
    el.style.transition = 'none'
    el.style.opacity = '0'
    void el.offsetHeight // 让浏览器先把透明这一帧定下来，下面的过渡才会生效
    el.style.transition = `opacity ${RETURN_FADE_MS}ms ease-in-out ${RETURN_DELAY_MS}ms`
    el.style.opacity = '1'
  }, [onRoute])

  return (
    <div
      ref={layerRef}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 4,
        visibility: visible ? 'visible' : 'hidden',
        pointerEvents: visible ? 'auto' : 'none',
      }}
      aria-hidden={!visible}
    >
      {/* 不在 Mindspace 页时三维画面暂停；看图详情时只是藏卡片，照常画 */}
      <InfiniteCanvas media={media} paused={!onRoute} />
    </div>
  )
}
