'use client'

import { useEffect } from 'react'
import GUI from 'lil-gui'

type ParamKey = 'speed' | 'fractalAmp' | 'terrainBaseHeight' | 'groundOffset'

const DEFAULTS: Record<ParamKey, number> = {
  speed: 2.0,
  fractalAmp: 0.06688,
  terrainBaseHeight: 0.8,
  groundOffset: 2.3,
}

function postToBackground(key: ParamKey, value: number) {
  const iframe = document.querySelector<HTMLIFrameElement>('.background-iframe')
  if (!iframe || !iframe.contentWindow) return
  iframe.contentWindow.postMessage({ source: 'kando-bg-gui', key, value }, '*')
}

export default function BackgroundGui() {
  useEffect(() => {
    const params: Record<ParamKey, number> = { ...DEFAULTS }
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

  return null
}
