'use client'

import { useEffect } from 'react'

// 背景音乐：一进入产品就循环播放，切页面、开关手势都不打断，只听侧边栏 Music 按钮的开关。
// 浏览器规定页面在用户点过或按过键之前不许出声，所以打开页面后如果被拦下，就在第一次点击或按键时开始播。
const SRC = '/sounds/music/day-one.mp3'
const VOLUME = 0.5
const FADE_MS = 1500 // 开和关都在 1.5 秒内渐变，不会突然响或突然断

export const MUSIC_TOGGLE_EVENT = 'kando-music-toggle'
export const MUSIC_STATE_EVENT = 'kando-music-state'

export default function BackgroundMusic() {
  useEffect(() => {
    const audio = new Audio(SRC)
    audio.loop = true
    audio.volume = 0
    let on = true // 用户想不想听，默认想听
    let fadeRaf = 0

    const announce = () => window.dispatchEvent(new CustomEvent(MUSIC_STATE_EVENT, { detail: { on } }))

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

    const unlock = () => {
      if (on) start()
    }
    const removeUnlock = () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
    window.addEventListener('pointerdown', unlock)
    window.addEventListener('keydown', unlock)

    const onToggle = () => {
      on = !on
      if (on) start()
      else fadeTo(0)
      announce()
    }
    window.addEventListener(MUSIC_TOGGLE_EVENT, onToggle)

    announce()
    start()

    return () => {
      cancelAnimationFrame(fadeRaf)
      removeUnlock()
      window.removeEventListener(MUSIC_TOGGLE_EVENT, onToggle)
      audio.pause()
      audio.src = ''
    }
  }, [])

  return null
}
