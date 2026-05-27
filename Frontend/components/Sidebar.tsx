'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useState } from 'react'
import { isOnboardingActive } from './infinite-canvas/onboarding-flag'

const PHASE_TWO_EVENT = 'kando:phase-two-start'
const PHASE_TWO_MS = 2000

type IconName = 'plus' | 'grid' | 'briefcase' | 'collapse' | 'expand' | 'pause' | 'play' | 'hand' | 'eye' | 'eyeOff'

const navItems: { href: string; label: string; icon: IconName }[] = [
  { href: '/upload', label: 'Upload', icon: 'plus' },
  { href: '/', label: 'Mindspace', icon: 'grid' },
  { href: '/themes', label: 'Themes', icon: 'briefcase' },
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
    case 'briefcase':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="2" y="5" width="14" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
          <path d="M5 5V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v1" stroke="currentColor" strokeWidth="1.4" />
          <line x1="6" y1="9.5" x2="12" y2="9.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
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
    case 'pause':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="4.5" y="3.5" width="3" height="11" rx="0.7" fill="currentColor" />
          <rect x="10.5" y="3.5" width="3" height="11" rx="0.7" fill="currentColor" />
        </svg>
      )
    case 'play':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M5 3.5 L14 9 L5 14.5 Z" fill="currentColor" />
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
    case 'eye':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" xmlns="http://www.w3.org/2000/svg">
          <path d="M1.5 9s2.7-5 7.5-5 7.5 5 7.5 5-2.7 5-7.5 5S1.5 9 1.5 9z" />
          <circle cx="9" cy="9" r="2.2" />
        </svg>
      )
    case 'eyeOff':
      return (
        <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" xmlns="http://www.w3.org/2000/svg">
          <path d="M3 3l12 12" />
          <path d="M6.2 5.7C4.1 6.9 2.5 9 2.5 9s2.7 5 7.5 5c1.4 0 2.6-.4 3.6-1" />
          <path d="M8 4.1c.3 0 .6-.1 1-.1 4.8 0 7.5 5 7.5 5s-.6 1-1.7 2.2" />
          <path d="M10.6 10.6a2.2 2.2 0 0 1-3.1-3.1" />
        </svg>
      )
    default:
      return null
  }
}

export default function Sidebar() {
  const pathname = usePathname()
  const [collapsed, setCollapsed] = useState(false)
  const hidden = pathname === '/upload' || pathname === '/themes'

  const classes = ['sidebar']
  if (collapsed) classes.push('collapsed')
  if (hidden) classes.push('hidden')

  const [zoomPaused, setZoomPaused] = useState(false)
  const toggleZoom = () => {
    const next = !zoomPaused
    setZoomPaused(next)
    window.dispatchEvent(new CustomEvent('kando-idle-zoom', { detail: { paused: next } }))
  }

  const [mindOff, setMindOff] = useState(false)
  const toggleMind = () => {
    const next = !mindOff
    setMindOff(next)
    window.dispatchEvent(new CustomEvent('kando:mindspace-toggle', { detail: { hidden: next } }))
  }

  const [handEnabled, setHandEnabled] = useState(false)
  const toggleHand = () => {
    const next = !handEnabled
    setHandEnabled(next)
    window.dispatchEvent(new CustomEvent('kando-hand-toggle', { detail: { enabled: next } }))
  }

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
    opacity: phaseTwoStarted ? 1 : 0,
    transition: phaseTwoStarted ? `opacity ${PHASE_TWO_MS}ms linear` : 'none',
  } as const

  return (
    <aside className={classes.join(' ')} aria-hidden={hidden} style={glassStyle}>
      {navItems.map((item) => {
        const active = pathname === item.href
        return (
          <Link
            key={item.href}
            href={item.href}
            className={active ? 'sidebar-item active' : 'sidebar-item'}
            aria-current={active ? 'page' : undefined}
          >
            <span className="sidebar-item-icon">
              <Icon name={item.icon} />
            </span>
            <span className="sidebar-item-label">{item.label}</span>
          </Link>
        )
      })}
      <div className="sidebar-divider" />
      <button
        type="button"
        className="sidebar-item"
        onClick={toggleMind}
        aria-label={mindOff ? 'Show Mindspace' : 'Hide Mindspace'}
      >
        <span className="sidebar-item-icon">
          <Icon name={mindOff ? 'eyeOff' : 'eye'} />
        </span>
        <span className="sidebar-item-label">{mindOff ? 'Mind off' : 'Mind on'}</span>
      </button>
      <button
        type="button"
        className="sidebar-item"
        onClick={toggleZoom}
        aria-label={zoomPaused ? 'Resume zoom' : 'Pause zoom'}
      >
        <span className="sidebar-item-icon">
          <Icon name={zoomPaused ? 'play' : 'pause'} />
        </span>
        <span className="sidebar-item-label">{zoomPaused ? 'Play' : 'Pause'}</span>
      </button>
      <button
        type="button"
        className="sidebar-item"
        onClick={toggleHand}
        aria-label={handEnabled ? 'Disable hand tracking' : 'Enable hand tracking'}
      >
        <span className="sidebar-item-icon">
          <Icon name="hand" />
        </span>
        <span className="sidebar-item-label">{handEnabled ? 'Hand off' : 'Hand on'}</span>
      </button>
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
