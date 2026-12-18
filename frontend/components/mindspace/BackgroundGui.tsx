'use client'

import { useEffect, useRef } from 'react'
import GUI from 'lil-gui'

type ParamKey = 'speed' | 'fractalAmp' | 'terrainBaseHeight' | 'groundOffset'

const DEFAULTS: Record<ParamKey, number> = {
  speed: 2.0,
  fractalAmp: 0.06688,
  terrainBaseHeight: 0.8,
  groundOffset: 2.3,
}

const PARAM_KEYS: ParamKey[] = ['speed', 'fractalAmp', 'terrainBaseHeight', 'groundOffset']

type BgParamsDetail = {
  target: Partial<Record<ParamKey, number>> | 'reset'
  duration?: number
}

function postToBackground(key: ParamKey, value: number) {
  const iframe = document.querySelector<HTMLIFrameElement>('.background-iframe')
  if (!iframe || !iframe.contentWindow) return
  iframe.contentWindow.postMessage({ source: 'kando-bg-gui', key, value }, '*')
}

// Pause/resume the background's own clock (fluid mode freezes it entirely).
function postPause(paused: boolean) {
  const iframe = document.querySelector<HTMLIFrameElement>('.background-iframe')
  if (!iframe || !iframe.contentWindow) return
  iframe.contentWindow.postMessage({ source: 'kando-bg-gui', key: 'paused', value: paused ? 1 : 0 }, '*')
}

const SHOW_PANEL = true

export default function BackgroundGui() {
  const currentRef = useRef<Record<ParamKey, number>>({ ...DEFAULTS })
  const savedSpeedRef = useRef<number | null>(null)
  const frozenRef = useRef(false)

  useEffect(() => {
    const params = currentRef.current
    const gui = new GUI({ title: 'Background' })
    gui.close()

    const flight = gui.addFolder('Flight Settings')
    flight.add(params, 'speed', 0, 10, 0.1)
      .name('Flight Speed')
      .listen()
      .onChange((v: number) => postToBackground('speed', v))

    const fractal = gui.addFolder('Fractal Light')
    fractal.add(params, 'fractalAmp', 0.01, 0.2)
      .name('Step Amplitude')
      .listen()
      .onChange((v: number) => postToBackground('fractalAmp', v))

    const terrain = gui.addFolder('Terrain Settings')
    terrain.add(params, 'terrainBaseHeight', 0, 3, 0.1)
      .name('Base Height')
      .listen()
      .onChange((v: number) => postToBackground('terrainBaseHeight', v))
    terrain.add(params, 'groundOffset', 0, 5, 0.1)
      .name('Ground Offset')
      .listen()
      .onChange((v: number) => postToBackground('groundOffset', v))

    const root = gui.domElement
    root.style.position = 'fixed'
    root.style.top = '12px'
    root.style.right = '12px'
    root.style.zIndex = '9999'
    // screenshot button hides anything marked like this
    root.dataset.noCapture = ''

    // Reset button on the title bar: eases every value back to DEFAULTS
    const reset = document.createElement('button')
    reset.type = 'button'
    reset.className = 'bg-gui-reset'
    reset.textContent = 'Reset'
    reset.addEventListener('click', (e) => {
      e.stopPropagation()
      window.dispatchEvent(new CustomEvent('kando:bg-params', { detail: { target: 'reset', duration: 600 } }))
    })
    root.appendChild(reset)
    // Panel hidden for now; set SHOW_PANEL to true to tune the background again
    if (!SHOW_PANEL) root.style.display = 'none'

    return () => {
      gui.destroy()
    }
  }, [])

  useEffect(() => {
    let rafId = 0

    const handler = (e: Event) => {
      const detail = (e as CustomEvent<BgParamsDetail>).detail
      if (!detail) return
      const target: Record<ParamKey, number> =
        detail.target === 'reset'
          ? { ...DEFAULTS }
          : { ...currentRef.current, ...detail.target }
      const duration = Math.max(1, detail.duration ?? 600)
      const start = { ...currentRef.current }
      const t0 = performance.now()
      if (rafId) cancelAnimationFrame(rafId)

      const tick = () => {
        const elapsed = performance.now() - t0
        const t = Math.min(1, elapsed / duration)
        for (const k of PARAM_KEYS) {
          let v = start[k] + (target[k] - start[k]) * t
          // While the canvas is frozen (fluid mode), the background must stay
          // still — pin flight speed to 0 regardless of detail open/close resets.
          if (k === 'speed' && frozenRef.current) v = 0
          currentRef.current[k] = v
          postToBackground(k, v)
        }
        if (t < 1) {
          rafId = requestAnimationFrame(tick)
        } else {
          rafId = 0
        }
      }
      rafId = requestAnimationFrame(tick)
    }

    window.addEventListener('kando:bg-params', handler)
    return () => {
      window.removeEventListener('kando:bg-params', handler)
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [])

  // Fluid mode freezes the canvas; the background flight must stop too.
  // Save the current flight speed, drop it to 0, restore it on unfreeze.
  useEffect(() => {
    const onFreeze = (e: Event) => {
      const frozen = !!(e as CustomEvent<{ frozen: boolean }>).detail?.frozen
      frozenRef.current = frozen
      postPause(frozen)
      if (frozen) {
        if (savedSpeedRef.current === null) savedSpeedRef.current = currentRef.current.speed
        currentRef.current.speed = 0
        postToBackground('speed', 0)
      } else {
        const v = savedSpeedRef.current ?? DEFAULTS.speed
        currentRef.current.speed = v
        postToBackground('speed', v)
        savedSpeedRef.current = null
      }
    }
    window.addEventListener('kando-canvas-freeze', onFreeze)
    return () => window.removeEventListener('kando-canvas-freeze', onFreeze)
  }, [])

  return null
}
