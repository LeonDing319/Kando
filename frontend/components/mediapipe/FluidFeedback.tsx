'use client'

import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import type { HandLandmarkerResult } from '@mediapipe/tasks-vision'

// Stable-fluid feedback overlay shown while Hand on is active.
// Fluid math based on "WebGL-Fluid-Simulation" by Pavel DoGreat,
// ported from the vfx-js stable-fluid example. The pointer/mouse that
// stirs the fluid is replaced by the tracked hand position (uHand),
// so the splat follows the hand instead of the cursor.

const copyShader = `
precision highp float;
uniform sampler2D src;
uniform vec2 resolution;
uniform vec2 offset;
out vec4 outColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - offset) / resolution;
    outColor = texture(src, uv);
}`

const curlShader = `
precision highp float;
uniform sampler2D velocity;
uniform vec2 resolution;
uniform vec2 offset;
out vec4 outColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - offset) / resolution;
    vec2 t = 1.0 / resolution;
    float L = texture(velocity, uv - vec2(t.x, 0.0)).y;
    float R = texture(velocity, uv + vec2(t.x, 0.0)).y;
    float T = texture(velocity, uv + vec2(0.0, t.y)).x;
    float B = texture(velocity, uv - vec2(0.0, t.y)).x;
    outColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`

// Splat center driven by hand: uHand is normalized uv (bottom-left origin),
// uHandDelta is normalized hand velocity per frame.
const vorticityShader = `
precision highp float;
uniform sampler2D velocity;
uniform sampler2D curl;
uniform vec2 resolution;
uniform vec2 offset;
uniform vec2 uHand;
uniform vec2 uHandDelta;
uniform float curlStrength;
uniform float splatForce;
uniform float splatRadius;
out vec4 outColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - offset) / resolution;
    vec2 t = 1.0 / resolution;
    float aspect = resolution.x / resolution.y;
    float L = abs(texture(curl, uv - vec2(t.x, 0.0)).x);
    float R = abs(texture(curl, uv + vec2(t.x, 0.0)).x);
    float T = abs(texture(curl, uv + vec2(0.0, t.y)).x);
    float B = abs(texture(curl, uv - vec2(0.0, t.y)).x);
    float C = texture(curl, uv).x;
    vec2 force = vec2(T - B, R - L);
    float len = length(force);
    force = len > 0.0001 ? force / len : vec2(0.0);
    force *= curlStrength * C;
    force.y *= -1.0;
    vec2 vel = texture(velocity, uv).xy;
    vel += force * 0.016;
    vel = clamp(vel, vec2(-1000.0), vec2(1000.0));
    vec2 diff = uv - uHand;
    diff.x *= aspect;
    float mSplat = exp(-dot(diff, diff) / splatRadius);
    vel += uHandDelta * mSplat * splatForce;
    outColor = vec4(vel, 0.0, 1.0);
}`

const divergenceShader = `
precision highp float;
uniform sampler2D vort_vel;
uniform vec2 resolution;
uniform vec2 offset;
out vec4 outColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - offset) / resolution;
    vec2 t = 1.0 / resolution;
    float L = texture(vort_vel, uv - vec2(t.x, 0.0)).x;
    float R = texture(vort_vel, uv + vec2(t.x, 0.0)).x;
    float T = texture(vort_vel, uv + vec2(0.0, t.y)).y;
    float B = texture(vort_vel, uv - vec2(0.0, t.y)).y;
    vec2 C = texture(vort_vel, uv).xy;
    if (uv.x - t.x < 0.0) L = -C.x;
    if (uv.x + t.x > 1.0) R = -C.x;
    if (uv.y + t.y > 1.0) T = -C.y;
    if (uv.y - t.y < 0.0) B = -C.y;
    outColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`

const pressureInitShader = `
precision highp float;
out vec4 outColor;
void main() { outColor = vec4(0.0); }`

const pressureShader = `
precision highp float;
uniform sampler2D src;
uniform sampler2D divergence;
uniform vec2 resolution;
uniform vec2 offset;
out vec4 outColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - offset) / resolution;
    vec2 t = 1.0 / resolution;
    float L = texture(src, uv - vec2(t.x, 0.0)).x;
    float R = texture(src, uv + vec2(t.x, 0.0)).x;
    float T = texture(src, uv + vec2(0.0, t.y)).x;
    float B = texture(src, uv - vec2(0.0, t.y)).x;
    float div = texture(divergence, uv).x;
    outColor = vec4((L + R + B + T - div) * 0.25, 0.0, 0.0, 1.0);
}`

function makeGradientShader(pressureBuffer: string) {
  return `
precision highp float;
uniform sampler2D vort_vel;
uniform sampler2D ${pressureBuffer};
uniform vec2 resolution;
uniform vec2 offset;
out vec4 outColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - offset) / resolution;
    vec2 t = 1.0 / resolution;
    float L = texture(${pressureBuffer}, uv - vec2(t.x, 0.0)).x;
    float R = texture(${pressureBuffer}, uv + vec2(t.x, 0.0)).x;
    float T = texture(${pressureBuffer}, uv + vec2(0.0, t.y)).x;
    float B = texture(${pressureBuffer}, uv - vec2(0.0, t.y)).x;
    vec2 vel = texture(vort_vel, uv).xy;
    vel -= vec2(R - L, T - B);
    outColor = vec4(vel, 0.0, 1.0);
}`
}

const advectVelShader = `
precision highp float;
uniform sampler2D proj_vel;
uniform vec2 resolution;
uniform vec2 offset;
uniform float velocityDissipation;
out vec4 outColor;
void main() {
    vec2 uv = (gl_FragCoord.xy - offset) / resolution;
    vec2 t = 1.0 / resolution;
    vec2 vel = texture(proj_vel, uv).xy;
    vec2 coord = uv - vel * t * 0.016;
    vec2 advected = texture(proj_vel, coord).xy;
    advected /= 1.0 + velocityDissipation * 0.016;
    outColor = vec4(advected, 0.0, 1.0);
}`

const displayShader = `
precision highp float;
uniform sampler2D velocity;
uniform sampler2D canvas;
uniform vec2 resolution;
uniform vec2 offset;
uniform vec2 simSize;
out vec4 outColor;

vec3 spectrum(float x) {
  return cos((x - vec3(0, .5, 1)) * vec3(.6, 1., .5) * 3.14);
}

void main() {
  vec2 uv = (gl_FragCoord.xy - offset) / resolution;
  vec2 vel = texture(velocity, uv).xy;

  vec2 disp = vel / simSize;
  float v = length(disp);

  const int N = 8;
  vec4 c = vec4(0.0);
  vec3 wsum = vec3(0.0);
  for (int i = 0; i < N; i++) {
    float t = float(i) / float(N - 1);
    vec3 w = max(vec3(0.0),
    cos((t - vec3(0.0, 0.5, 1.0)) * 3.14159 * 0.5));
    vec4 s = texture(canvas, uv - disp * 0.3 * (t + 0.3) * v);
    c.rgb += s.rgb * w;
    c.a   += s.a * (w.r + w.g + w.b) / 3.0;
    wsum  += w;
  }
  c.rgb /= wsum;
  c.a /= (wsum.r + wsum.g + wsum.b) / 3.0;
  outColor = c;

  vec4 c2 = vec4(spectrum(sin(v * 2.) * 0.4 + 0.6), 1);
  outColor += c2 * (smoothstep(.2, .8, v) * 0.5);

  float edge = smoothstep(.003, .0, abs(v - 0.25));
  outColor = abs(outColor - edge * 0.5);
}`

type FluidPass = {
  frag: string
  target?: string
  persistent?: boolean
  float?: boolean
  size?: [number, number]
  uniforms?: Record<string, unknown>
}

type BuildOpts = {
  simSize: [number, number]
  uHand: () => [number, number]
  uHandDelta: () => [number, number]
  pressureIterations: number
  curlStrength: number
  velocityDissipation: number
  splatForce: number
  splatRadius: number
  time: () => number
}

function buildFluidPasses(opts: BuildOpts): FluidPass[] {
  const { simSize } = opts
  const pressurePasses: FluidPass[] = []
  pressurePasses.push({ frag: pressureInitShader, target: 'p_a', float: true, size: simSize })
  let lastTarget = 'p_a'
  for (let i = 0; i < opts.pressureIterations; i++) {
    lastTarget = i % 2 === 0 ? 'p_b' : 'p_a'
    pressurePasses.push({ frag: pressureShader, target: lastTarget, float: true, size: simSize })
  }
  return [
    { frag: copyShader, target: 'canvas' },
    { frag: curlShader, target: 'curl', float: true, size: simSize },
    {
      frag: vorticityShader,
      target: 'vort_vel',
      float: true,
      size: simSize,
      uniforms: {
        uHand: opts.uHand,
        uHandDelta: opts.uHandDelta,
        curlStrength: opts.curlStrength,
        splatForce: opts.splatForce,
        splatRadius: opts.splatRadius,
      },
    },
    { frag: divergenceShader, target: 'divergence', float: true, size: simSize },
    ...pressurePasses,
    { frag: makeGradientShader(lastTarget), target: 'proj_vel', float: true, size: simSize },
    {
      frag: advectVelShader,
      target: 'velocity',
      persistent: true,
      float: true,
      size: simSize,
      uniforms: { velocityDissipation: opts.velocityDissipation },
    },
    { frag: displayShader, uniforms: { time: opts.time, simSize } },
  ]
}

const overlayStyle: CSSProperties = {
  position: 'fixed',
  inset: 0,
  zIndex: 25,
  pointerEvents: 'none',
  background: 'transparent',
}

export default function FluidFeedback() {
  // Active only when Hand on AND the fist gesture has switched to fluid mode.
  const [active, setActive] = useState(false)
  const overlayRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let handOn = false
    let mode: 'navigate' | 'fluid' = 'navigate'
    const update = () => setActive(handOn && mode === 'fluid')
    const onToggle = (e: Event) => {
      handOn = !!(e as CustomEvent<{ enabled: boolean }>).detail?.enabled
      if (!handOn) mode = 'navigate'
      update()
    }
    const onMode = (e: Event) => {
      mode = (e as CustomEvent<{ mode: string }>).detail?.mode === 'fluid' ? 'fluid' : 'navigate'
      update()
    }
    window.addEventListener('kando-hand-toggle', onToggle)
    window.addEventListener('kando-hand-mode', onMode)
    return () => {
      window.removeEventListener('kando-hand-toggle', onToggle)
      window.removeEventListener('kando-hand-mode', onMode)
    }
  }, [])

  useEffect(() => {
    if (!active) return
    let cancelled = false
    let vfx: { destroy: () => void } | null = null

    // hand position (normalized uv, bottom-left origin) + per-frame velocity
    let hand: [number, number] = [0.5, 0.5]
    let delta: [number, number] = [0, 0]
    let hasHand = false

    const onHand = (e: Event) => {
      const result = (e as CustomEvent<HandLandmarkerResult>).detail
      if (!result || result.landmarks.length === 0) {
        hasHand = false
        return
      }
      const palm = result.landmarks[0][9]
      // mirror X to match the mirrored camera preview; flip Y to bottom-left origin
      const ux = 1 - palm.x
      const uy = 1 - palm.y
      if (hasHand) {
        delta = [delta[0] + (ux - hand[0]), delta[1] + (uy - hand[1])]
      }
      hand = [ux, uy]
      hasHand = true
    }
    window.addEventListener('kando-hand', onHand)

    async function setup() {
      const { VFX } = await import('@vfx-js/core')
      if (cancelled || !overlayRef.current) return

      const SIM = 256
      const aspect = document.documentElement.clientWidth / document.documentElement.clientHeight
      const simSize: [number, number] =
        aspect > 1 ? [Math.round(SIM * aspect), SIM] : [SIM, Math.round(SIM / aspect)]

      const passes = buildFluidPasses({
        simSize,
        uHand: () => hand,
        uHandDelta: () => {
          const d: [number, number] = delta
          delta = [delta[0] * 0.9, delta[1] * 0.9]
          return d
        },
        time: () => performance.now() / 1000,
        pressureIterations: 12,
        curlStrength: 20,
        velocityDissipation: 1,
        splatForce: 4000,
        splatRadius: 0.002,
      })

      const instance = new VFX({ postEffect: passes, zIndex: 25 } as never)
      await instance.add(overlayRef.current, { shader: 'none' } as never)
      instance.play()
      vfx = instance as unknown as { destroy: () => void }
    }
    setup()

    return () => {
      cancelled = true
      window.removeEventListener('kando-hand', onHand)
      if (vfx) vfx.destroy()
    }
  }, [active])

  if (!active) return null

  return <div ref={overlayRef} style={overlayStyle} aria-hidden />
}
