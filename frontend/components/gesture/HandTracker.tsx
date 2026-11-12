'use client'

import { useEffect, useRef, useState } from 'react'
import { HandLandmarker, FilesetResolver, type HandLandmarkerResult, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import type { CSSProperties } from 'react'

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.2/wasm'
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'

const PAN_DEADZONE = 0.08
const PAN_RANGE = 0.3
const ZOOM_DEADZONE = 0.05
const ZOOM_RANGE = 0.3
const STABILIZE_FRAMES = 30
const STABILIZE_STD = 0.005
const TOGGLE_DEBOUNCE_MS = 600
const FIST_FOLD_COUNT = 3
const PINCH_RATIO = 0.45
const CLICK_DEBOUNCE_MS = 500

// A finger is "folded" when its tip is closer to the wrist than its PIP joint.
// Fist when at least FIST_FOLD_COUNT of the four non-thumb fingers are folded.
const FINGER_TIP_PIP: [number, number][] = [
  [8, 6],
  [12, 10],
  [16, 14],
  [20, 18],
]

function isFist(hand: NormalizedLandmark[]): boolean {
  const wrist = hand[0]
  let folded = 0
  for (const [tip, pip] of FINGER_TIP_PIP) {
    const dt = (hand[tip].x - wrist.x) ** 2 + (hand[tip].y - wrist.y) ** 2
    const dp = (hand[pip].x - wrist.x) ** 2 + (hand[pip].y - wrist.y) ** 2
    if (dt < dp) folded++
  }
  return folded >= FIST_FOLD_COUNT
}

function applyDeadzone(value: number, deadzone: number, range: number): number {
  const abs = Math.abs(value)
  if (abs < deadzone) return 0
  const sign = value < 0 ? (-1) : 1
  const norm = (abs + deadzone * (-1)) / (range + deadzone * (-1))
  const clamped = Math.min(1, norm)
  return sign * clamped
}

function dispatchCmd(panX: number, panY: number, zoom: number) {
  window.dispatchEvent(new CustomEvent('kando-hand-command', { detail: { panX, panY, zoom } }))
}

const HAND_CONNECTIONS: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
]

function drawResult(result: HandLandmarkerResult, canvas: HTMLCanvasElement | null, video: HTMLVideoElement) {
  if (!canvas) return
  const w = video.videoWidth
  const h = video.videoHeight
  if (!w || !h) return
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  // no camera image: only the hand skeleton, over the glass panel behind
  ctx.clearRect(0, 0, w, h)
  for (const hand of result.landmarks) {
    ctx.strokeStyle = '#00ff88'
    ctx.lineWidth = 2
    for (const [a, b] of HAND_CONNECTIONS) {
      const pa = hand[a]
      const pb = hand[b]
      ctx.beginPath()
      ctx.moveTo(pa.x * w, pa.y * h)
      ctx.lineTo(pb.x * w, pb.y * h)
      ctx.stroke()
    }
    ctx.fillStyle = '#ff0066'
    for (const p of hand) {
      ctx.beginPath()
      ctx.arc(p.x * w, p.y * h, 4, 0, Math.PI * 2)
      ctx.fill()
    }
  }
}

const wrapStyle: CSSProperties = {
  position: 'fixed',
  left: '50%',
  bottom: 12,
  transform: 'translateX(-50%)',
  zIndex: 32,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 8,
}

const toggleStyle: CSSProperties = {
  padding: '8px 14px',
  background: 'rgba(20, 20, 30, 0.75)',
  color: '#fff',
  border: '1px solid rgba(255,255,255,0.18)',
  borderRadius: 999,
  fontFamily: 'monospace',
  fontSize: 12,
  cursor: 'pointer',
}

const panelStyle: CSSProperties = {
  position: 'relative',
  width: 240,
  overflow: 'hidden',
  // the build drops backdrop-filter from the stylesheet, so set it inline like the sidebar does
  backdropFilter: 'blur(22px) saturate(100%)',
  WebkitBackdropFilter: 'blur(22px) saturate(100%)',
}

const canvasStyle: CSSProperties = {
  width: '100%',
  height: 'auto',
  display: 'block',
  transform: 'scaleX(-1)',
}

export default function HandTracker() {
  const [enabled, setEnabled] = useState(false)
  const statusRef = useRef<'idle' | 'loading' | 'running' | 'error' | 'calibrating'>('idle')

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ enabled: boolean }>).detail
      setEnabled(!!detail?.enabled)
    }
    window.addEventListener('kando-hand-toggle', handler)
    return () => window.removeEventListener('kando-hand-toggle', handler)
  }, [])

  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let raf = 0
    let landmarker: HandLandmarker | null = null
    let stream: MediaStream | null = null
    let baseHandSize: number | null = null
    let stabilizeBuffer: number[] = []
    let mode: 'navigate' | 'fluid' = 'navigate'
    let wasFist = false
    let lastToggleTs = 0
    let wasPinch = false
    let lastClickTs = 0
    let detailOpen = false
    // state label shown at the bottom of the camera preview
    let shownLabel = ''
    const showState = (label: string) => {
      if (label === shownLabel || !stateRef.current) return
      stateRef.current.textContent = label
      shownLabel = label
    }

    const onDetailToggle = (e: Event) => {
      detailOpen = !!(e as CustomEvent<{ open: boolean }>).detail?.open
    }
    window.addEventListener('kando:detail-toggle', onDetailToggle)

    async function setup() {
      try {
        statusRef.current = 'loading'
        const fileset = await FilesetResolver.forVisionTasks(WASM_URL)
        if (cancelled) return
        landmarker = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
          runningMode: 'VIDEO',
          numHands: 2,
        })
        if (cancelled) return

        stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } })
        if (cancelled) return
        const video = videoRef.current
        if (!video) return
        video.srcObject = stream
        await video.play()

        statusRef.current = 'running'

        const loop = () => {
          if (cancelled || !landmarker || !video) return
          const ts = performance.now()
          const result = landmarker.detectForVideo(video, ts)
          drawResult(result, canvasRef.current, video)
          window.dispatchEvent(new CustomEvent<HandLandmarkerResult>('kando-hand', { detail: result }))

          if (result.landmarks.length > 0) {
            const hand = result.landmarks[0]

            // Fist toggles navigate/fluid mode — but is fully disabled while an
            // image is open. Then the only active gesture is a pinch to exit.
            const fist = isFist(hand)
            if (!detailOpen && fist && !wasFist && ts - lastToggleTs > TOGGLE_DEBOUNCE_MS) {
              mode = mode === 'fluid' ? 'navigate' : 'fluid'
              lastToggleTs = ts
              const frozen = mode === 'fluid'
              window.dispatchEvent(new CustomEvent('kando-hand-mode', { detail: { mode } }))
              window.dispatchEvent(new CustomEvent('kando-canvas-freeze', { detail: { frozen } }))
              // re-calibrate zoom next time we return to navigate
              baseHandSize = null
              stabilizeBuffer = []
            }
            wasFist = fist

            if (mode === 'fluid') {
              // canvas is frozen; hand stirs the fluid (via the kando-hand event above)
              // and acts as a cursor: pinch (thumb tip + index tip) = click.
              const thumb = hand[4]
              const index = hand[8]
              const palm = hand[9]
              const pinchDist = Math.sqrt((thumb.x - index.x) ** 2 + (thumb.y - index.y) ** 2)
              const wrist = hand[0]
              const span = Math.sqrt((wrist.x - palm.x) ** 2 + (wrist.y - palm.y) ** 2)
              // A real pinch keeps the middle finger extended; a fist curls it in.
              // Require both (not a fist AND middle extended) so a fist never reads as a pinch.
              const midTip = (hand[12].x - wrist.x) ** 2 + (hand[12].y - wrist.y) ** 2
              const midPip = (hand[10].x - wrist.x) ** 2 + (hand[10].y - wrist.y) ** 2
              const midExtended = midTip > midPip
              const pinch = !fist && midExtended && span > 0 && pinchDist < span * PINCH_RATIO
              if (pinch !== wasPinch) {
                // drives the reticle: outer ring contracts while pinched
                window.dispatchEvent(new CustomEvent('kando-hand-pinch', { detail: { down: pinch } }))
              }
              // The debounce also keeps the pinch that opened an image from
              // immediately closing it again.
              if (pinch && !wasPinch && ts - lastClickTs > CLICK_DEBOUNCE_MS) {
                if (detailOpen) {
                  // image open: single pinch = go back to mindspace
                  window.dispatchEvent(new CustomEvent('kando-hand-back'))
                  lastClickTs = ts
                } else {
                  // mindspace: single pinch = click at the cursor (fluid position)
                  const ndcX = 1 + palm.x * (-2)
                  const ndcY = 1 + palm.y * (-2)
                  window.dispatchEvent(new CustomEvent('kando-hand-click', { detail: { x: ndcX, y: ndcY } }))
                  lastClickTs = ts
                }
              }
              wasPinch = pinch
              showState(detailOpen ? 'Viewing · Pinch to go back' : 'Interact · Pinch to open')
              dispatchCmd(0, 0, 0)
              raf = requestAnimationFrame(loop)
              return
            }

            const wrist = hand[0]
            const midBase = hand[9]
            const dx = wrist.x + midBase.x * (-1)
            const dy = wrist.y + midBase.y * (-1)
            const handSize = Math.sqrt(dx * dx + dy * dy)

            if (baseHandSize === null) {
              stabilizeBuffer.push(handSize)
              if (stabilizeBuffer.length > STABILIZE_FRAMES) stabilizeBuffer.shift()
              if (stabilizeBuffer.length === STABILIZE_FRAMES) {
                const mean = stabilizeBuffer.reduce((a, b) => a + b, 0) / STABILIZE_FRAMES
                let varianceSum = 0
                for (const v of stabilizeBuffer) {
                  const diff = v + mean * (-1)
                  varianceSum += diff * diff
                }
                const std = Math.sqrt(varianceSum / STABILIZE_FRAMES)
                if (std < STABILIZE_STD) {
                  baseHandSize = mean
                  stabilizeBuffer = []
                }
              }
              statusRef.current = 'calibrating'
              showState('Calibrating · Hold still')
              dispatchCmd(0, 0, 0)
            } else {
              statusRef.current = 'running'
              showState('Navigate · Make a fist to interact')
              const screenX = 1 + midBase.x * (-1)
              const offsetX = screenX + 0.5 * (-1)
              const offsetY = 0.5 + midBase.y * (-1)
              const offsetLen = Math.sqrt(offsetX * offsetX + offsetY * offsetY)
              let panX = 0
              let panY = 0
              if (offsetLen > PAN_DEADZONE) {
                const norm = Math.min(1, (offsetLen + PAN_DEADZONE * (-1)) / (PAN_RANGE + PAN_DEADZONE * (-1)))
                const normCubed = norm * norm * norm
                const unitX = offsetX / offsetLen
                const unitY = offsetY / offsetLen
                panX = unitX * normCubed
                panY = unitY * normCubed
              }
              const ratio = handSize / baseHandSize + (-1)
              const zoomLinear = applyDeadzone(ratio, ZOOM_DEADZONE, ZOOM_RANGE)
              const zoomSign = zoomLinear < 0 ? (-1) : 1
              const zoomAbs = zoomLinear * zoomSign
              const zoom = zoomSign * zoomAbs * zoomAbs * zoomAbs
              dispatchCmd(panX, panY, zoom)
            }
          } else {
            baseHandSize = null
            stabilizeBuffer = []
            wasFist = false
            if (wasPinch) window.dispatchEvent(new CustomEvent('kando-hand-pinch', { detail: { down: false } }))
            wasPinch = false
            showState('No hand detected')
            dispatchCmd(0, 0, 0)
          }

          raf = requestAnimationFrame(loop)
        }
        loop()
      } catch (err) {
        statusRef.current = 'error'
        console.error('Hand tracker failed', err)
      }
    }
    setup()

    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      window.removeEventListener('kando:detail-toggle', onDetailToggle)
      if (stream) stream.getTracks().forEach((t) => t.stop())
      if (landmarker) landmarker.close()
      dispatchCmd(0, 0, 0)
      // reset to navigate and unfreeze the canvas when hand tracking is turned off
      window.dispatchEvent(new CustomEvent('kando-hand-mode', { detail: { mode: 'navigate' } }))
      window.dispatchEvent(new CustomEvent('kando-canvas-freeze', { detail: { frozen: false } }))
    }
  }, [enabled])

  if (!enabled) return null

  return (
    <div style={wrapStyle}>
      <div className="hand-panel" style={panelStyle}>
        <video ref={videoRef} playsInline muted style={{ display: 'none' }} />
        {/* 一开始就按摄像头的 4:3 占好位置，面板直接是最终大小，不会先扁后高 */}
        <canvas ref={canvasRef} width={640} height={480} style={canvasStyle} />
        <div
          ref={stateRef}
          style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '0 0 12px', color: '#fff', fontSize: 14, letterSpacing: '0.02em', textAlign: 'center' }}
        >
          Starting camera
        </div>
      </div>
    </div>
  )
}
