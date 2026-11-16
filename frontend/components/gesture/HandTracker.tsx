'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { HandLandmarker, FilesetResolver, type HandLandmarkerResult, type NormalizedLandmark } from '@mediapipe/tasks-vision'
import type { CSSProperties } from 'react'
import { pointerDown, pointerMove, pointerReset, pointerUp } from './virtualPointer'

// 握拳多久退出手势，以及握多久才开始显示倒计时（毫秒）
const FIST_EXIT_MS = 3000
const COUNTDOWN_SHOW_MS = 400
// 握拳多久以内松开算「快速握一下」，用来切换浏览和静止
const TOGGLE_MAX_HOLD_MS = 1000
// 倒计时开始时往前飞的速度（1 是手往前推到底；1.2 已经是画面允许的最快速度）
const COUNTDOWN_FORWARD = 1.2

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
// 手势光标的平滑：每帧往手的位置追这么多，越小越稳但越慢
const CURSOR_SMOOTH = 0.35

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

// 手势面板放在屏幕右侧正中
const wrapStyle: CSSProperties = {
  position: 'fixed',
  right: 24,
  top: '50%',
  transform: 'translateY(-50%)',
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
  width: 300,
  overflow: 'hidden',
  // the build drops backdrop-filter from the stylesheet, so set it inline like the sidebar does
  backdropFilter: 'blur(22px) saturate(100%)',
  WebkitBackdropFilter: 'blur(22px) saturate(100%)',
}

// 浏览模式下的握拳倒计时数字（这时屏幕上没有手势光标），跟着手掌，白色带柔光
const countdownStyle: CSSProperties = {
  position: 'fixed',
  left: 0,
  top: 0,
  transform: 'translate(-50%, -50%)',
  zIndex: 60,
  pointerEvents: 'none',
  color: '#fff',
  fontSize: 22,
  fontWeight: 500,
  textShadow: '0 0 18px rgba(255,255,255,0.8), 0 0 40px rgba(170,190,255,0.6)',
  opacity: 0,
  transition: 'opacity 0.15s',
}

const canvasStyle: CSSProperties = {
  width: '100%',
  height: '100%',
  objectFit: 'cover',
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
  const countdownRef = useRef<HTMLDivElement>(null)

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
    // 握拳不放超过 3 秒就退出手势：握住的起始时间，0 表示现在没握拳
    let fistSince = 0
    // 倒计时数字：静止模式下画在手势光标里（替换中心圆点）；浏览模式下没有光标，就在手掌位置单独显示
    let shownCount = 0
    const setCountdown = (n: number, palm: NormalizedLandmark | null) => {
      if (n !== shownCount) {
        shownCount = n
        window.dispatchEvent(new CustomEvent('kando-fist-countdown', { detail: { n } }))
      }
      const el = countdownRef.current
      if (!el) return
      if (n > 0 && mode === 'navigate' && !onAgent && palm) {
        el.style.left = `${(1 - palm.x) * window.innerWidth}px`
        el.style.top = `${palm.y * window.innerHeight}px`
        el.textContent = String(n)
        el.style.opacity = '1'
      } else {
        el.style.opacity = '0'
      }
    }
    // 现在是不是在 Agent 页。Agent 页和 Mindspace 是两套手势：
    // Agent 页一打开就是光标，捏合等于鼠标点击和拖动，不飞、不冻背景，Mindspace 完全不受影响；
    // Mindspace 的浏览或静止状态记在 mode 里，切回来时原样恢复
    let onAgent = false
    // 手势光标在屏幕上的位置（屏幕点），和画面里的光标圈用同一个平滑，捏合就点在光标圈中心
    let cursorX = -1
    let cursorY = -1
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

          // 切页面时换一套手势：进 Agent 页直接出光标、解冻背景；回 Mindspace 恢复离开前的状态
          const nowOnAgent = window.location.pathname === '/themes'
          if (nowOnAgent !== onAgent) {
            onAgent = nowOnAgent
            pointerReset()
            wasPinch = false
            const shownMode = onAgent ? 'fluid' : mode
            window.dispatchEvent(new CustomEvent('kando-hand-mode', { detail: { mode: shownMode } }))
            window.dispatchEvent(new CustomEvent('kando-canvas-freeze', { detail: { frozen: !onAgent && mode === 'fluid' } }))
            baseHandSize = null
            stabilizeBuffer = []
          }

          if (result.landmarks.length > 0) {
            const hand = result.landmarks[0]

            // 手势光标：跟手掌中心走，左右镜像，带一点平滑，然后告诉画面里的光标圈画在哪
            const tx = (1 - hand[9].x) * window.innerWidth
            const ty = hand[9].y * window.innerHeight
            if (cursorX < 0) {
              cursorX = tx
              cursorY = ty
            } else {
              cursorX += (tx - cursorX) * CURSOR_SMOOTH
              cursorY += (ty - cursorY) * CURSOR_SMOOTH
            }
            window.dispatchEvent(new CustomEvent('kando-hand-cursor', { detail: { x: cursorX, y: cursorY } }))

            // Fist toggles navigate/fluid mode — but is fully disabled while an
            // image is open. Then the only active gesture is a pinch to exit.
            const fist = isFist(hand)
            // 握拳切换模式改成在「松开」时生效，而且只认 1 秒内的快速握拳；握住不放是要退出手势，见下面的倒计时
            const quickFistReleased = !fist && wasFist && fistSince > 0 && ts - fistSince < TOGGLE_MAX_HOLD_MS
            // Agent 页没有浏览和静止之分，快速握拳不切换
            if (!onAgent && !detailOpen && quickFistReleased && ts - lastToggleTs > TOGGLE_DEBOUNCE_MS) {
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

            // 握拳不放：0.4 秒后光标中心的圆点变成倒计时 3、2、1，满 3 秒退出手势（等于点了 Hand off），中途松开就取消
            if (fist && !detailOpen) {
              if (!fistSince) fistSince = ts
              const held = ts - fistSince
              if (held >= FIST_EXIT_MS) {
                setCountdown(0, hand[9])
                cancelled = true
                window.dispatchEvent(new CustomEvent('kando-hand-toggle', { detail: { enabled: false } }))
                return
              }
              setCountdown(held >= COUNTDOWN_SHOW_MS ? 3 - Math.floor(held / 1000) : 0, hand[9])
            } else {
              fistSince = 0
              setCountdown(0, hand[9])
            }

            if (mode === 'fluid' || onAgent) {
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
              // Agent 页：手势就是鼠标。捏下去 = 按下，捏着挪 = 拖，松开 = 松开（没怎么挪就算点了一下），
              // 不捏的时候光标挪动 = 鼠标悬停移动
              if (onAgent) {
                if (pinch && !wasPinch && ts - lastClickTs > CLICK_DEBOUNCE_MS) {
                  pointerDown(cursorX, cursorY)
                  lastClickTs = ts
                } else if (!pinch && wasPinch) {
                  pointerUp(cursorX, cursorY)
                } else {
                  pointerMove(cursorX, cursorY)
                }
                wasPinch = pinch
                showState('Agent · Pinch to click')
                dispatchCmd(0, 0, 0)
                raf = requestAnimationFrame(loop)
                return
              }

              // The debounce also keeps the pinch that opened an image from
              // immediately closing it again.
              // 光标停在侧边栏这类按钮上时，捏一下就点那个按钮（比如点 Agent 切过去），不去点后面的图
              const ui = document.elementFromPoint(cursorX, cursorY)?.closest('.sidebar, button, a, [role="button"]')
              if (pinch && !wasPinch && ui && !detailOpen && ts - lastClickTs > CLICK_DEBOUNCE_MS) {
                pointerDown(cursorX, cursorY)
                pointerUp(cursorX, cursorY)
                lastClickTs = ts
              } else if (pinch && !wasPinch && ts - lastClickTs > CLICK_DEBOUNCE_MS) {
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

            // 握拳倒计时期间：不按手的大小推拉（握拳时手变小，会被当成往后拉），而是整体往前飞。
            // 3 一出现就是最快，经过 2、1 慢慢减速，到退出时回到平时的速度，然后关掉手势
            if (fistSince && !detailOpen) {
              const held = ts - fistSince
              if (held >= COUNTDOWN_SHOW_MS) {
                const k = Math.min(1, (held - COUNTDOWN_SHOW_MS) / (FIST_EXIT_MS - COUNTDOWN_SHOW_MS))
                dispatchCmd(0, 0, COUNTDOWN_FORWARD * (1 - k) * (1 - k))
              } else {
                dispatchCmd(0, 0, 0)
              }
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
            fistSince = 0
            setCountdown(0, null)
            if (wasPinch) window.dispatchEvent(new CustomEvent('kando-hand-pinch', { detail: { down: false } }))
            wasPinch = false
            // 手离开镜头：没松开的拖动先松开，光标下次从手出现的位置重新开始
            pointerReset()
            cursorX = -1
            cursorY = -1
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
      pointerReset()
      window.removeEventListener('kando:detail-toggle', onDetailToggle)
      if (stream) stream.getTracks().forEach((t) => t.stop())
      if (landmarker) landmarker.close()
      dispatchCmd(0, 0, 0)
      // reset to navigate and unfreeze the canvas when hand tracking is turned off
      window.dispatchEvent(new CustomEvent('kando-hand-mode', { detail: { mode: 'navigate' } }))
      window.dispatchEvent(new CustomEvent('kando-canvas-freeze', { detail: { frozen: false } }))
    }
  }, [enabled])

  // 面板高度跟左边侧边栏一样：两边都在屏幕竖直正中，高度一样，上下边就对齐了。
  // 宽度再跟自己的高度一样，变成正方形。只读侧边栏的高度，不动侧边栏
  const [panelHeight, setPanelHeight] = useState<number | null>(null)
  useEffect(() => {
    if (!enabled) return
    const sidebar = document.querySelector<HTMLElement>('.sidebar')
    if (!sidebar) return
    // 量屏幕上实际显示的高度：侧边栏整体放大了 10%，要算上放大后的大小
    const measure = () => setPanelHeight(sidebar.getBoundingClientRect().height)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(sidebar)
    return () => observer.disconnect()
  }, [enabled])

  if (!enabled) return null

  return (
    <div style={wrapStyle}>
      {createPortal(<div ref={countdownRef} style={countdownStyle} />, document.body)}
      <div className="hand-panel" style={{ ...panelStyle, height: panelHeight ?? undefined, width: panelHeight ?? panelStyle.width }}>
        <video ref={videoRef} playsInline muted style={{ display: 'none' }} />
        {/* 摄像头画面铺满面板，多出来的上下或左右裁掉，不变形 */}
        <canvas ref={canvasRef} width={640} height={480} style={canvasStyle} />
        <div
          ref={stateRef}
          style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: '0 0 12px', color: '#fff', fontSize: 17, letterSpacing: '0.02em', textAlign: 'center' }}
        >
          Starting camera
        </div>
      </div>
    </div>
  )
}
