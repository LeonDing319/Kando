'use client'

import { useState } from 'react'

// Saves exactly what is on screen inside the page area to Desktop/Kando截图.
// Everything marked data-no-capture (this button, the tuning panel) is hidden first.
// Works in a normal Chrome window or full screen, at 100% zoom.
export default function ScreenshotButton() {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')

  async function capture() {
    if (state === 'busy') return
    setState('busy')
    document.body.classList.add('capturing')
    try {
      // wait until the hidden UI is really off screen
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      await new Promise((r) => setTimeout(r, 60))

      // page area on screen: the browser toolbar sits above it
      const rect = {
        x: window.screenX + (window.outerWidth - window.innerWidth),
        y: window.screenY + (window.outerHeight - window.innerHeight),
        w: window.innerWidth,
        h: window.innerHeight,
      }
      const res = await fetch('/api/screenshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(rect),
      })
      if (!res.ok) throw new Error(`save failed: ${res.status}`)
      setState('done')
    } catch (err) {
      console.error('[screenshot]', err)
      setState('error')
    }
    document.body.classList.remove('capturing')
    setTimeout(() => setState('idle'), 1200)
  }

  return (
    <button
      type="button"
      className={`screenshot-button ${state}`}
      onClick={capture}
      aria-label="Take screenshot"
      data-no-capture=""
    >
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
        <path d="M2.5 6a1.5 1.5 0 0 1 1.5-1.5h2l1.2-1.8h3.6L12 4.5h2A1.5 1.5 0 0 1 15.5 6v7.5A1.5 1.5 0 0 1 14 15H4a1.5 1.5 0 0 1-1.5-1.5Z" />
        <circle cx="9" cy="9.5" r="2.8" />
      </svg>
    </button>
  )
}
