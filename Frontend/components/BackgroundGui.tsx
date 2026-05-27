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

export default function BackgroundGui() {
  const currentRef = useRef<Record<ParamKey, number>>({ ...DEFAULTS })

  useEffect(() => {
    const params = currentRef.current
    const gui = new GUI({ title: 'Background' })
    gui.close()

    const flight = gui.addFolder('Flight Settings')
    flight.add(params, 'speed', 0, 10, 0.1)
      .name('Flight Speed')
      .onChange((v: number) => postToBackground('speed', v))

    const fractal = gui.addFolder('Fractal Light')
    fractal.add(params, 'fractalAmp', 0.01, 0.2)
      .name('Step Amplitude')
      .onChange((v: number) => postToBackground('fractalAmp', v))

    const terrain = gui.addFolder('Terrain Settings')
    terrain.add(params, 'terrainBaseHeight', 0, 3, 0.1)
      .name('Base Height')
      .onChange((v: number) => postToBackground('terrainBaseHeight', v))
    terrain.add(params, 'groundOffset', 0, 5, 0.1)
      .name('Ground Offset')
      .onChange((v: number) => postToBackground('groundOffset', v))

    const root = gui.domElement
    root.style.position = 'fixed'
    root.style.top = '12px'
    root.style.right = '12px'
    root.style.zIndex = '9999'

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
          const v = start[k] + (target[k] - start[k]) * t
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

  return null
}
