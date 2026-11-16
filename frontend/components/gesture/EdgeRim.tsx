'use client'

// Agent 页的彩虹光边：打开手势、手在镜头里时，屏幕四周一圈淡彩光边，颜色绕着屏幕慢慢转，
// 手势光标靠近哪条边，那条边就朝光标鼓起来，光标挪得快时鼓包两侧荡开波纹。
// 和 Mindspace 边缘效果里的「彩虹边框」是同一套算法和参数；Mindspace 里另外几项（内容弯折、拉伸、彩色描边）
// 只能作用在 Mindspace 的三维画面上，Agent 页不做。
// Mindspace 自己的边缘效果画在它的三维画面里，所以这一层只在 Agent 页出现，两边不会叠在一起。

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import {
  RIM,
  RIM_WHITE,
  MOUSE_REACH_PX,
  BULGE_PX,
  BULGE_SPREAD_PX,
  BULGE_FAR,
  HAND_GONE_MS,
  CURSOR_SPEED_FULL_PX,
  CURSOR_BULGE_BOOST,
  WAVE_PX,
  WAVE_LENGTH_PX,
} from '@/components/mindspace/infinite-canvas/edge-lens'

const vertex = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`

// 和 Mindspace 边缘效果里「彩虹边框」那一段一样，只是底下没有画面，只画光边
const fragment = `
precision highp float;
uniform vec2 uRes;
uniform vec2 uMouse;
uniform float uPull;
uniform float uDpr;
uniform float uBulge;
uniform float uAmount;
uniform float uWave;
uniform float uTime;

vec3 hue(float h) {
  return 0.5 + 0.5 * cos(6.28318 * (h + vec3(0.0, 0.33, 0.67)));
}

void main() {
  vec2 px = gl_FragCoord.xy;
  vec2 uv = px / uRes;
  float dl = px.x;
  float dr = uRes.x - px.x;
  float db = px.y;
  float dtp = uRes.y - px.y;
  float d = min(min(dl, dr), min(db, dtp));
  // 四条边都朝光标鼓：沿着这条边离光标越近鼓得越高；光标离这条边越近鼓得越明显
  float along;
  float mDist;
  if (d == dl) { along = abs(px.y - uMouse.y); mDist = uMouse.x; }
  else if (d == dr) { along = abs(px.y - uMouse.y); mDist = uRes.x - uMouse.x; }
  else if (d == db) { along = abs(px.x - uMouse.x); mDist = uMouse.y; }
  else { along = abs(px.x - uMouse.x); mDist = uRes.y - uMouse.y; }
  float nearEdge = 1.0 - smoothstep(0.0, ${MOUSE_REACH_PX.toFixed(1)} * uDpr, mDist);
  float amp = uPull * mix(${BULGE_FAR.toFixed(3)}, 1.0, nearEdge);
  float sg = ${BULGE_SPREAD_PX.toFixed(1)} * uDpr * (1.0 + mDist / (600.0 * uDpr));
  float blob = amp * uBulge * uDpr * exp(-along * along / (2.0 * sg * sg));
  // 波纹：鼓包两侧沿着边荡开，往外走、越远越弱，光标停下就慢慢平
  float wsg = sg * 2.6;
  float ripple = sin(along / (${WAVE_LENGTH_PX.toFixed(1)} * uDpr) - uTime * 7.0) * exp(-along * along / (2.0 * wsg * wsg));
  blob += amp * uWave * ${WAVE_PX.toFixed(1)} * uDpr * ripple;
  float e = d - blob;
  float line = exp(-abs(e) / (4.5 * uDpr)) * 0.7;
  float halo = exp(-max(e, 0.0) / (34.0 * uDpr)) * 0.26;
  float fill = e < 0.0 ? 0.7 : 0.0;
  float rimAmt = clamp((line + halo + fill) * ${RIM.toFixed(3)}, 0.0, 1.0) * 0.6 * uAmount;
  vec2 q = uv - 0.5;
  float ang = atan(q.y, q.x) / 6.28318;
  vec3 rimCol = mix(hue(ang + uTime * 0.05), vec3(1.0), ${RIM_WHITE.toFixed(3)});
  // 颜色乘过透明度再输出，叠到网页上才不会发灰或出方块
  gl_FragColor = vec4(rimCol * rimAmt, rimAmt);
}
`

export default function EdgeRim() {
  const pathname = usePathname()
  const [handOn, setHandOn] = useState(false)
  useEffect(() => {
    const onToggle = (e: Event) => setHandOn(!!(e as CustomEvent<{ enabled: boolean }>).detail?.enabled)
    window.addEventListener('kando-hand-toggle', onToggle)
    return () => window.removeEventListener('kando-hand-toggle', onToggle)
  }, [])

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const active = handOn && pathname === '/themes'

  useEffect(() => {
    if (!active) return
    const canvas = canvasRef.current
    const gl = canvas?.getContext('webgl', { premultipliedAlpha: true, alpha: true })
    if (!canvas || !gl) return

    // 建一个铺满屏幕的方块，用上面的光边算法给每个像素上色
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!
      gl.shaderSource(sh, src)
      gl.compileShader(sh)
      return sh
    }
    const program = gl.createProgram()!
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex))
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment))
    gl.linkProgram(program)
    gl.useProgram(program)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const aPos = gl.getAttribLocation(program, 'aPos')
    gl.enableVertexAttribArray(aPos)
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0)
    const loc = (n: string) => gl.getUniformLocation(program, n)
    const u = {
      res: loc('uRes'), mouse: loc('uMouse'), pull: loc('uPull'), dpr: loc('uDpr'),
      bulge: loc('uBulge'), amount: loc('uAmount'), wave: loc('uWave'), time: loc('uTime'),
    }

    // 手势光标的位置和最后一次看到手的时间：手离开镜头 1 秒后光边慢慢消失
    let cursor = { x: -9999, y: -9999 }
    let handAt = 0
    const onCursor = (e: Event) => {
      const d = (e as CustomEvent<{ x: number; y: number }>).detail
      if (!d) return
      cursor = { x: d.x, y: d.y }
      handAt = performance.now()
    }
    window.addEventListener('kando-hand-cursor', onCursor)

    // 平滑后的数值，和 Mindspace 边缘效果一样的追赶速度
    let amount = 0
    let pull = 0
    let speed = 0
    let mouse = { x: -9999, y: -9999 }
    let last = { x: -9999, y: -9999 }
    const start = performance.now()
    let frame = 0

    const draw = () => {
      const dpr = window.devicePixelRatio || 1
      const w = Math.round(window.innerWidth * dpr)
      const h = Math.round(window.innerHeight * dpr)
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      gl.viewport(0, 0, w, h)

      const now = performance.now()
      const handHere = now - handAt < HAND_GONE_MS
      amount += ((handHere ? 1 : 0) - amount) * 0.08
      // 光标挪得多快：涨得快、落得慢，停下后波纹约一秒内平复
      const moved = cursor.x < -999 || last.x < -999 ? 0 : Math.hypot(cursor.x - last.x, cursor.y - last.y)
      last = { ...cursor }
      const goal = Math.min(1, moved / CURSOR_SPEED_FULL_PX)
      speed += (goal - speed) * (goal > speed ? 0.3 : 0.05)
      pull += ((cursor.x < -999 ? 0 : 1) - pull) * 0.08
      if (mouse.x < -999) mouse = { ...cursor }
      else mouse = { x: mouse.x + (cursor.x - mouse.x) * 0.14, y: mouse.y + (cursor.y - mouse.y) * 0.14 }

      gl.uniform2f(u.res, w, h)
      // 屏幕坐标原点在左上，这里原点在左下，上下翻一下
      gl.uniform2f(u.mouse, mouse.x * dpr, (window.innerHeight - mouse.y) * dpr)
      gl.uniform1f(u.pull, pull)
      gl.uniform1f(u.dpr, dpr)
      gl.uniform1f(u.bulge, BULGE_PX * (1 + CURSOR_BULGE_BOOST * speed))
      gl.uniform1f(u.amount, amount)
      gl.uniform1f(u.wave, speed)
      gl.uniform1f(u.time, (now - start) / 1000)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      frame = requestAnimationFrame(draw)
    }
    frame = requestAnimationFrame(draw)

    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('kando-hand-cursor', onCursor)
      gl.deleteProgram(program)
      gl.deleteBuffer(buf)
    }
  }, [active])

  if (!active) return null
  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      style={{ position: 'fixed', inset: 0, width: '100vw', height: '100vh', zIndex: 24, pointerEvents: 'none' }}
    />
  )
}
