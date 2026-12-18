'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { isOnboardingActive } from '@/components/mindspace/infinite-canvas/onboarding-flag'

const PHASE_TWO_EVENT = 'kando:phase-two-start'
const PHASE_TWO_MS = 2000

type IconName = 'plus' | 'grid' | 'sparkle' | 'collapse' | 'expand' | 'hand'

const navItems: { href: string; label: string; icon: IconName }[] = [
  { href: '/upload', label: 'Upload', icon: 'plus' },
  { href: '/', label: 'Mindspace', icon: 'grid' },
  { href: '/themes', label: 'Agent', icon: 'sparkle' },
]

function Icon({ name }: { name: IconName }) {
  switch (name) {
    case 'plus':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <line x1="9" y1="3" x2="9" y2="15" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <line x1="3" y1="9" x2="15" y2="9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      )
    case 'grid':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="2" y="2" width="5.5" height="5.5" rx="1.3" stroke="currentColor" strokeWidth="1.4" />
          <rect x="10.5" y="2" width="5.5" height="5.5" rx="1.3" stroke="currentColor" strokeWidth="1.4" />
          <rect x="2" y="10.5" width="5.5" height="5.5" rx="1.3" stroke="currentColor" strokeWidth="1.4" />
          <rect x="10.5" y="10.5" width="5.5" height="5.5" rx="1.3" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      )
    // Agent：一大一小两颗四角星，和 Agent 按钮、Run Agent 上的 ✦ 是同一个符号
    case 'sparkle':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M8 2.5C8.5 6 10 7.5 13.5 8C10 8.5 8.5 10 8 13.5C7.5 10 6 8.5 2.5 8C6 7.5 7.5 6 8 2.5Z"
            stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round"
          />
          <path
            d="M13.5 11.5C13.7 12.9 14.1 13.3 15.5 13.5C14.1 13.7 13.7 14.1 13.5 15.5C13.3 14.1 12.9 13.7 11.5 13.5C12.9 13.3 13.3 12.9 13.5 11.5Z"
            stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round"
          />
        </svg>
      )
    case 'collapse':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <polyline points="11,4 5,9 11,14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
      )
    case 'expand':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <polyline points="7,4 13,9 7,14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
      )
    case 'hand':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" xmlns="http://www.w3.org/2000/svg">
          <path d="M6 9V3.8a1 1 0 0 1 2 0V8" />
          <path d="M8 8V3a1 1 0 0 1 2 0v5" />
          <path d="M10 8V3.5a1 1 0 0 1 2 0V9" />
          <path d="M12 9V5a1 1 0 0 1 2 0v7c0 2.2-1.8 4-4 4H8c-1.1 0-2.1-.6-2.7-1.5L3 11c-.4-.6-.2-1.4.4-1.7.5-.3 1.2-.2 1.5.3L6 11" />
        </svg>
      )
    default:
      return null
  }
}

export default function Sidebar() {
  const pathname = usePathname()
  const [collapsed, setCollapsed] = useState(false)
  const [detailOpen, setDetailOpen] = useState(false)

  useEffect(() => {
    const onDetailToggle = (e: Event) => {
      const detail = (e as CustomEvent<{ open: boolean }>).detail
      setDetailOpen(!!detail?.open)
    }
    window.addEventListener('kando:detail-toggle', onDetailToggle)
    return () => window.removeEventListener('kando:detail-toggle', onDetailToggle)
  }, [])

  // 主题页也一直显示侧边栏，只有上传页和看图详情时藏起来
  const hidden = pathname === '/upload' || detailOpen

  const classes = ['sidebar']
  if (collapsed) classes.push('collapsed')
  if (hidden) classes.push('hidden')
  // Agent 页背景偏亮，侧边栏单独加一点灰底、字调亮；Mindspace 那边保持原样
  if (pathname === '/themes') classes.push('sidebar-agent')

  const [handEnabled, setHandEnabled] = useState(false)
  // 手势也可能被别处关掉（握拳 3 秒倒计时），按钮文字跟着变
  useEffect(() => {
    const onToggle = (e: Event) => setHandEnabled(!!(e as CustomEvent<{ enabled: boolean }>).detail?.enabled)
    window.addEventListener('kando-hand-toggle', onToggle)
    return () => window.removeEventListener('kando-hand-toggle', onToggle)
  }, [])
  const toggleHand = () => {
    const next = !handEnabled
    setHandEnabled(next)
    window.dispatchEvent(new CustomEvent('kando-hand-toggle', { detail: { enabled: next } }))
  }
  // 手势只在 Mindspace 有：别的页面不显示 Hand on 按钮；开着手势离开 Mindspace 时自动关掉，摄像头也一起关
  const handAllowed = pathname === '/'
  useEffect(() => {
    if (!handAllowed && handEnabled) {
      // 发出「关掉手势」：手势那边关摄像头，上面的监听也会把按钮状态改成关
      window.dispatchEvent(new CustomEvent('kando-hand-toggle', { detail: { enabled: false } }))
    }
  }, [handAllowed, handEnabled])

  const [phaseTwoStarted, setPhaseTwoStarted] = useState(() => !isOnboardingActive())
  useEffect(() => {
    if (phaseTwoStarted) return
    const onPhaseTwo = () => setPhaseTwoStarted(true)
    window.addEventListener(PHASE_TWO_EVENT, onPhaseTwo)
    return () => window.removeEventListener(PHASE_TWO_EVENT, onPhaseTwo)
  }, [phaseTwoStarted])

  const glassStyle = {
    backdropFilter: 'blur(22px) saturate(100%)',
    WebkitBackdropFilter: 'blur(22px) saturate(100%)',
    opacity: hidden ? 0 : (phaseTwoStarted ? 1 : 0),
    transition: hidden
      ? 'none'
      : phaseTwoStarted
        ? `opacity ${PHASE_TWO_MS}ms linear`
        : 'none',
  } as const

  return (
    <aside className={classes.join(' ')} aria-hidden={hidden} style={glassStyle}>
      {navItems.map((item) => {
        const active = pathname === item.href
        return (
          <Link
            key={item.href}
            href={item.href}
            className={[
              'sidebar-item',
              active ? 'active' : '',
              item.href === '/' ? 'sidebar-item-mindspace' : '',
            ].filter(Boolean).join(' ')}
            aria-current={active ? 'page' : undefined}
          >
            <span className="sidebar-item-icon">
              <Icon name={item.icon} />
            </span>
            <span className="sidebar-item-label">{item.label}</span>
          </Link>
        )
      })}
      {/* Hand on 只在 Mindspace 显示。不直接删掉：放在一个能伸缩的格子里，
          切页面时格子带弹性地慢慢收起或撑开，侧边栏跟着平滑变高变矮，不会一下跳 */}
      <div className={`sidebar-hand-slot${handAllowed ? ' open' : ''}`} aria-hidden={!handAllowed}>
      <button
        type="button"
        className="sidebar-item"
        onClick={toggleHand}
        tabIndex={handAllowed ? 0 : -1}
        aria-label={handEnabled ? 'Disable hand tracking' : 'Enable hand tracking'}
      >
        <span className="sidebar-item-icon">
          <Icon name="hand" />
        </span>
        <span className="sidebar-item-label">{handEnabled ? 'Hand off' : 'Hand on'}</span>
      </button>
      </div>
      <div className="sidebar-divider" />
      <button
        type="button"
        className="sidebar-item"
        onClick={() => setCollapsed((c) => !c)}
        aria-label={collapsed ? 'Show sidebar' : 'Hide sidebar'}
      >
        <span className="sidebar-item-icon">
          <Icon name={collapsed ? 'expand' : 'collapse'} />
        </span>
        <span className="sidebar-item-label">{collapsed ? 'Show' : 'Hide'}</span>
      </button>
    </aside>
  )
}
