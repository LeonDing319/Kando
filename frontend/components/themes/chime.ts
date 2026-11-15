// Agent 跑完时的提示音：叮叮叮三个上行的音（E5、G5、C6），用浏览器自带的声音合成，不用音频文件
export function playChime() {
  const AudioCtx = window.AudioContext
  if (!AudioCtx) return
  const ctx = new AudioCtx()
  const notes = [659.25, 783.99, 1046.5]
  notes.forEach((freq, i) => {
    const start = ctx.currentTime + i * 0.13
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    // 很快响起，再慢慢淡出，像敲了一下玻璃
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(0.16, start + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.9)
    osc.connect(gain).connect(ctx.destination)
    osc.start(start)
    osc.stop(start + 0.95)
  })
  setTimeout(() => ctx.close(), 1600)
}
