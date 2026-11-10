'use client'

import { useEffect } from 'react'
import {
  markOnboardingStart,
  markOnboardingEnd,
  markPhaseTwoStart,
} from './infinite-canvas/onboarding-flag'

const PHASE_ONE_MS = 3000
const PHASE_TWO_MS = 2000
const START_OFFSET = 5
const END_OFFSET = 2.3
const PHASE_TWO_EVENT = 'kando:phase-two-start'

function postOffset(iframe: HTMLIFrameElement, value: number) {
  const win = iframe.contentWindow
  if (!win) return
  win.postMessage(
    { source: 'kando-bg-gui', key: 'groundOffset', value },
    '*',
  )
}

export default function OnboardingChoreographer() {
  useEffect(() => {
    const iframe = document.querySelector<HTMLIFrameElement>('.background-iframe')
    if (!iframe) return

    let rafId = 0
    let endTimerId: ReturnType<typeof setTimeout> | null = null
    let cancelled = false
    let started = false

    const run = () => {
      if (cancelled || started) return
      started = true
      markOnboardingStart()
      postOffset(iframe, START_OFFSET)
      const t0 = performance.now()
      const tick = () => {
        if (cancelled) return
        const elapsed = performance.now() - t0
        const t = Math.min(1, elapsed / PHASE_ONE_MS)
        const value = START_OFFSET + (END_OFFSET - START_OFFSET) * t
        postOffset(iframe, value)
        if (t < 1) {
          rafId = requestAnimationFrame(tick)
        } else {
          postOffset(iframe, END_OFFSET)
          markPhaseTwoStart()
          window.dispatchEvent(new CustomEvent(PHASE_TWO_EVENT))
          endTimerId = setTimeout(() => {
            markOnboardingEnd()
            endTimerId = null
          }, PHASE_TWO_MS)
        }
      }
      rafId = requestAnimationFrame(tick)
    }

    const ready = iframe.contentDocument?.readyState === 'complete'
    if (ready) {
      run()
    } else {
      iframe.addEventListener('load', run, { once: true })
    }

    return () => {
      cancelled = true
      if (rafId) cancelAnimationFrame(rafId)
      if (endTimerId) clearTimeout(endTimerId)
      iframe.removeEventListener('load', run)
      markOnboardingEnd()
    }
  }, [])

  return null
}
