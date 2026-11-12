'use client'

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'

// 背景音乐：一进入产品就循环播放，切页面、开关手势都不打断，只听左下角圆形音乐按钮的开关。
// 浏览器规定页面在用户点过或按过键之前不许出声，所以打开页面后如果被拦下，就在第一次点击或按键时开始播。
const SRC = '/sounds/music/day-one.mp3'
const VOLUME = 0.5
const FADE_MS = 1500 // 开和关都在 1.5 秒内渐变，不会突然响或突然断
const BUTTON_SIZE = 44

// 圆形按钮，和手势面板、侧边栏同一种磨砂玻璃（模糊要写在行内样式里才稳定生效）
const buttonStyle: CSSProperties = {
  position: 'fixed',
  left: 24,
  bottom: 24,
  zIndex: 33,
  width: BUTTON_SIZE,
  height: BUTTON_SIZE,
  borderRadius: '50%',
  border: 'none',
  padding: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  color: '#fff',
  cursor: 'pointer',
  transition: 'opacity 0.3s',
  backdropFilter: 'blur(22px) saturate(100%)',
  WebkitBackdropFilter: 'blur(22px) saturate(100%)',
}

export default function BackgroundMusic() {
  const [on, setOn] = useState(true)
  const toggleRef = useRef<() => void>(() => {})

  useEffect(() => {
    const audio = new Audio(SRC)
    audio.loop = true
    audio.volume = 0
    let wantOn = true // 用户想不想听，默认想听
    let fadeRaf = 0

    // 音量从当前值渐变到目标值，渐到 0 时暂停
    const fadeTo = (target: number) => {
      cancelAnimationFrame(fadeRaf)
      const from = audio.volume
      const start = performance.now()
      const step = () => {
        const k = Math.min(1, (performance.now() - start) / FADE_MS)
        audio.volume = from + (target - from) * k
        if (k < 1) fadeRaf = requestAnimationFrame(step)
        else if (target === 0) audio.pause()
      }
      step()
    }

    const removeUnlock = () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
    const start = () => {
      audio
        .play()
        .then(() => {
          removeUnlock()
          fadeTo(VOLUME)
        })
        .catch(() => {
          // 被浏览器拦下，等用户第一次点击或按键
        })
    }
    function unlock() {
      if (wantOn) start()
    }
    window.addEventListener('pointerdown', unlock)
    window.addEventListener('keydown', unlock)

    toggleRef.current = () => {
      // 还被浏览器拦着没响时，点按钮就是「开始放」，不是关掉
      if (wantOn && audio.paused) {
        start()
        return
      }
      wantOn = !wantOn
      setOn(wantOn)
      if (wantOn) start()
      else fadeTo(0)
    }

    start()

    return () => {
      cancelAnimationFrame(fadeRaf)
      removeUnlock()
      audio.pause()
      audio.src = ''
    }
  }, [])

  return (
    <button
      type="button"
      className="hand-panel"
      style={{ ...buttonStyle, opacity: on ? 1 : 0.5 }}
      // 点按钮本身不算「第一次点击解锁」，否则关音乐的那一下会先把音乐放出来
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => toggleRef.current()}
      aria-label={on ? 'Turn music off' : 'Turn music on'}
      aria-pressed={on}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7 13.5V4l8-1.5V12" />
        <circle cx="5" cy="13.5" r="2" />
        <circle cx="13" cy="12" r="2" />
        {/* 关着的时候加一道斜线 */}
        {!on && <line x1="2.5" y1="2.5" x2="15.5" y2="15.5" />}
      </svg>
    </button>
  )
}
