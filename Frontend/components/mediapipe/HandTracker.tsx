'use client'

import { useEffect, useRef, useState } from 'react'
import { HandLandmarker, FilesetResolver, type HandLandmarkerResult, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import type { CSSProperties } from 'react'

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm'
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'

const PAN_DEADZONE = 0.08
const PAN_RANGE = 0.3
const ZOOM_DEADZONE = 0.05
const ZOOM_RANGE = 0.3
const STABILIZE_FRAMES = 30
const STABILIZE_STD = 0.005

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
  ctx.clearRect(0, 0, w, h)
  ctx.drawImage(video, 0, 0, w, h)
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
  right: 12,
  bottom: 12,
  zIndex: 30,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-end',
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
  width: 240,
  borderRadius: 10,
  overflow: 'hidden',
  background: 'rgba(20,20,30,0.75)',
  border: '1px solid rgba(255,255,255,0.18)',
}

const canvasStyle: CSSProperties = {
  width: '100%',
  height: 'auto',
  display: 'block',
  transform: 'scaleX(-1)',
}

export default function HandTracker() {
  const [enabled, setEnabled] = useState(false)
  const [status, setStatus] = useState<'idle' | 'loading' | 'running' | 'error' | 'calibrating'>('idle')
  const [debugCmd, setDebugCmd] = useState({ panX: 0, panY: 0, zoom: 0 })
  const [debugSize, setDebugSize] = useState({ cur: 0, base: 0, calibProgress: 0 })

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ enabled: boolean }>).detail
      setEnabled(!!detail?.enabled)
    }
    window.addEventListener('kando-hand-toggle', handler)
    return () => window.removeEventListener('kando-hand-toggle', handler)
  }, [])

  const [errMsg, setErrMsg] = useState('')
  const [handCount, setHandCount] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    let raf = 0
    let landmarker: HandLandmarker | null = null
    let stream: MediaStream | null = null
    let baseHandSize: number | null = null
    let stabilizeBuffer: number[] = []

    async function setup() {
      try {
        setStatus('loading')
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

        setStatus('running')

        const loop = () => {
          if (cancelled || !landmarker || !video) return
          const ts = performance.now()
          const result = landmarker.detectForVideo(video, ts)
          setHandCount(result.landmarks.length)
          drawResult(result, canvasRef.current, video)
          window.dispatchEvent(new CustomEvent<HandLandmarkerResult>('kando-hand', { detail: result }))

          if (result.landmarks.length > 0) {
            const hand = result.landmarks[0]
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
              setStatus('calibrating')
              setDebugSize({ cur: handSize, base: 0, calibProgress: stabilizeBuffer.length })
              dispatchCmd(0, 0, 0)
              setDebugCmd({ panX: 0, panY: 0, zoom: 0 })
            } else {
              if (status !== 'running') setStatus('running')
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
              setDebugCmd({ panX, panY, zoom })
              setDebugSize({ cur: handSize, base: baseHandSize, calibProgress: STABILIZE_FRAMES })
            }
          } else {
            baseHandSize = null
            stabilizeBuffer = []
            dispatchCmd(0, 0, 0)
            setDebugCmd({ panX: 0, panY: 0, zoom: 0 })
            setDebugSize({ cur: 0, base: 0, calibProgress: 0 })
          }

          raf = requestAnimationFrame(loop)
        }
        loop()
      } catch (err) {
        setStatus('error')
        setErrMsg(err instanceof Error ? err.message : String(err))
      }
    }
    setup()

    return () => {
      cancelled = true
      cancelAnimationFrame(raf)
      if (stream) stream.getTracks().forEach((t) => t.stop())
      if (landmarker) landmarker.close()
      dispatchCmd(0, 0, 0)
    }
  }, [enabled])

  if (!enabled) return null

  return (
    <div style={wrapStyle}>
      <div style={panelStyle}>
        <video ref={videoRef} playsInline muted style={{ display: 'none' }} />
        <canvas ref={canvasRef} style={canvasStyle} />
        <div style={{ padding: '6px 10px', color: '#fff', fontFamily: 'monospace', fontSize: 11, display: 'flex', justifyContent: 'space-between' }}>
          <span>{status}</span>
          <span>hands: {handCount}</span>
        </div>
        <div style={{ padding: '0 10px 6px', color: '#9cf', fontFamily: 'monospace', fontSize: 10 }}>
          x: {debugCmd.panX.toFixed(2)}　y: {debugCmd.panY.toFixed(2)}　z: {debugCmd.zoom.toFixed(2)}
        </div>
        <div style={{ padding: '0 10px 8px', color: '#fc9', fontFamily: 'monospace', fontSize: 10 }}>
          {status === 'calibrating' && `校准 ${debugSize.calibProgress}/${STABILIZE_FRAMES}　保持手不动`}
          {status === 'running' && `cur: ${debugSize.cur.toFixed(3)}　base: ${debugSize.base.toFixed(3)}`}
        </div>
        {status === 'error' && (
          <div style={{ padding: '6px 10px', color: '#ff6666', fontSize: 11 }}>{errMsg}</div>
        )}
      </div>
    </div>
  )
}
