'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useState } from 'react'

type IconName = 'plus' | 'grid' | 'briefcase' | 'collapse' | 'expand'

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

  const glassStyle = {
    backdropFilter: 'blur(22px) saturate(100%)',
    WebkitBackdropFilter: 'blur(22px) saturate(100%)',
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
