'use client'

// 主题图谱的 3D 版本：每张图是一颗水晶球，球之间按相似关系连线，线上偶尔有光点像流星一样滑过，
// 整团忽快忽慢、方向飘忽地自己转。球永远把照片那一面朝向镜头，所以转起来也能看清缩略图。

import { Suspense, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useLoader, useThree, type ThreeEvent } from '@react-three/fiber'
import { Html, Line, OrbitControls } from '@react-three/drei'
import * as THREE from 'three'

export type GraphNode = {
  id: string
  type: string | null
  preview_url: string | null
  title: string
}

export type GraphEdge = { source: string; target: string; similarity: number }

const SPHERE_R = 0.42
// 整团的半径，2.9 是上限，不再加大。最外圈转动时会在弹窗边缘被裁掉、转回来再出现
const CLOUD_R = 2.9
const CLICK_MOVE_PX = 5

// 第一步：算每个球在空间里的位置。
// 先把球均匀撒在一个球面上，再反复做三件事：球和球互相推开，有连线的互相拉近，所有球往中心收一点。
// 连线的理想长度看相似度：越像的两张靠得越近，不太像的离得远一些，画面就有疏有密。
function layout3D(nodes: GraphNode[], edges: GraphEdge[]): Map<string, THREE.Vector3> {
  const n = nodes.length
  const pos = nodes.map((_, i) => {
    const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(1 - y * y)
    const a = i * Math.PI * (3 - Math.sqrt(5))
    return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(CLOUD_R)
  })
  const index = new Map(nodes.map((nd, i) => [nd.id, i]))
  const sims = edges.map((e) => e.similarity)
  const lo = Math.min(...sims)
  const hi = Math.max(...sims)
  const pairs = edges
    .map((e) => {
      const t = hi > lo ? (e.similarity - lo) / (hi - lo) : 0.5
      // 连线理想长度：最像 1.1，最不像 2.8（原来 1.2 到 2.6），远近差距拉开一点，球大小和整团半径不变
      return [index.get(e.source), index.get(e.target), 1.1 + (1 - t) * 1.7] as const
    })
    .filter((p): p is readonly [number, number, number] => p[0] !== undefined && p[1] !== undefined)

  const tmp = new THREE.Vector3()
  for (let step = 0; step < 300; step++) {
    const move = pos.map(() => new THREE.Vector3())
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        tmp.subVectors(pos[i], pos[j])
        const d = Math.max(tmp.length(), 0.1)
        tmp.multiplyScalar(0.6 / (d * d * d))
        move[i].add(tmp)
        move[j].sub(tmp)
      }
    }
    for (const [a, b, rest] of pairs) {
      tmp.subVectors(pos[b], pos[a])
      const d = tmp.length()
      tmp.multiplyScalar(((d - rest) / Math.max(d, 0.01)) * 0.08)
      move[a].add(tmp)
      move[b].sub(tmp)
    }
    for (let i = 0; i < n; i++) {
      move[i].addScaledVector(pos[i], -0.02)
      pos[i].add(move[i].clampLength(0, 0.3))
    }
  }

  // 整团挪到正中，再缩放到固定大小，节点多少都能装进画面
  const center = new THREE.Vector3()
  pos.forEach((p) => center.add(p))
  center.divideScalar(Math.max(n, 1))
  let far = 0
  pos.forEach((p) => {
    p.sub(center)
    far = Math.max(far, p.length())
  })
  const scale = far > 0 ? Math.min(CLOUD_R / far, 1.4) : 1
  pos.forEach((p) => p.multiplyScalar(scale))

  return new Map(nodes.map((nd, i) => [nd.id, pos[i]]))
}

// 第二步：水晶球的结构是「里面一颗贴着照片的球 + 外面一层玻璃高光壳」。
// 照片只铺在内球正面约 140 度的弧面上，比铺满半个球畸变小得多，看得清；
// 照片不受灯光影响，没有暗面；内球会轻轻左右转，照片在弧面上滑动，立体感就出来了。

// 后端给的是 8000 端口的图片地址，WebGL 贴图跨端口会被浏览器拦，改走前端自己的同源图片通道（Mindspace 也用这条）
function toSameOrigin(url: string): string {
  return url.replace(/^https?:\/\/[^/]+\/static\/(images|uploads)\//, (_m, kind: string) =>
    `/api/img/${kind === 'images' ? 'materials' : 'uploads'}/`,
  )
}

// 进主题页就在后台把所有主题的照片提前加载进缓存，点开图谱时照片已经在了，不会先看到空球
export function preloadThemePhotos(urls: string[]) {
  if (urls.length) useLoader.preload(THREE.TextureLoader, urls.map(toSameOrigin))
}

// 照片在球面上铺多大的角度：越大越立体但边缘越弯，越小越平越清楚
const PHOTO_SPAN_DEG = 140
const INNER_R = SPHERE_R * 0.9

function nodeHue(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return Math.abs(h) % 360
}

const photoVertex = /* glsl */ `
  varying vec2 vUv;
  varying float vFacing;
  void main() {
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vFacing = dot(normalize(normalMatrix * normal), normalize(-mv.xyz));
    gl_Position = projectionMatrix * mv;
  }
`
// 把球面坐标换算成照片坐标：正面中心对准照片中心，超出照片的部分镜像延续，不留接缝
const photoFragment = /* glsl */ `
  uniform sampler2D uMap;
  uniform vec2 uRepeat;
  uniform vec2 uOffset;
  varying vec2 vUv;
  varying float vFacing;
  vec2 mirror(vec2 t) { return 1.0 - abs(mod(t, 2.0) - 1.0); }
  void main() {
    vec2 t = mirror(vUv * uRepeat + uOffset);
    vec3 c = texture2D(uMap, t).rgb;
    // 只在最外圈轻轻压一点点，让球有体积，中间保持原图亮度
    c *= mix(0.82, 1.0, smoothstep(0.0, 0.35, vFacing));
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
  }
`

function PhotoSphere({ url }: { url: string }) {
  const tex = useLoader(THREE.TextureLoader, toSameOrigin(url))
  const uniforms = useMemo(() => {
    const map = tex.clone()
    const img = map.image as { width: number; height: number }
    const cw = img.width > img.height ? img.height / img.width : 1
    const ch = img.height > img.width ? img.width / img.height : 1
    const spanU = PHOTO_SPAN_DEG / 360
    const spanV = PHOTO_SPAN_DEG / 180
    const rx = cw / spanU
    const ry = ch / spanV
    map.colorSpace = THREE.SRGBColorSpace
    map.anisotropy = 8
    map.needsUpdate = true
    return {
      uMap: { value: map },
      uRepeat: { value: new THREE.Vector2(rx, ry) },
      // 球的正面中心在横向 0.25、纵向 0.5 的位置，对准照片正中
      uOffset: { value: new THREE.Vector2(0.5 - 0.25 * rx, 0.5 - 0.5 * ry) },
    }
  }, [tex])
  return (
    <mesh>
      <sphereGeometry args={[INNER_R, 96, 64]} />
      <shaderMaterial vertexShader={photoVertex} fragmentShader={photoFragment} uniforms={uniforms} />
    </mesh>
  )
}

// Agent 生成的节点没有图片，球里放一团会发光的彩色核心
function AgentCore({ id }: { id: string }) {
  const color = useMemo(() => new THREE.Color(`hsl(${nodeHue(id)}, 85%, 62%)`), [id])
  return (
    <mesh>
      <sphereGeometry args={[SPHERE_R * 0.5, 48, 32]} />
      <meshBasicMaterial color={color} toneMapped={false} />
    </mesh>
  )
}

// 玻璃壳：只往画面上「加光」，不会把里面的照片压暗。
// 几层光叠在一起：轮廓亮边、左上一道弯曲长条高光、右下一道淡反光条、一片柔和反光、底部焦散光
const glassVertex = /* glsl */ `
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`
const glassFragment = /* glsl */ `
  uniform vec3 uRim;
  uniform float uRimStrength;
  uniform float uGlow;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec3 n = normalize(vN);
    vec3 v = normalize(vV);
    float ndv = clamp(dot(n, v), 0.0, 1.0);
    float rim = pow(1.0 - ndv, 2.6) * uRimStrength;

    // 高光不再是一个圆点，而是沿着球面弯曲的长条，像柔光箱照在玻璃球上的倒影。
    // p 是球面上这一点在画面里离球心的方向和距离：角度决定高光在哪一边，距离决定贴着多靠外的一圈
    vec2 p = n.xy;
    float r = length(p);
    float ang = atan(p.y, p.x);
    float front = step(0.0, n.z);

    // 左上方一道主高光长条
    float mainArc = (1.0 - smoothstep(0.35, 0.85, abs(ang - 2.3)))
                  * (1.0 - smoothstep(0.025, 0.1, abs(r - 0.74)));
    // 右下方一道淡一些的反光长条，让球有前后两面的厚度感
    float backArc = (1.0 - smoothstep(0.3, 0.7, abs(ang + 0.8)))
                  * (1.0 - smoothstep(0.015, 0.06, abs(r - 0.88)));

    vec3 L = normalize(vec3(-0.55, 0.65, 0.6));
    float sheen = pow(max(dot(n, normalize(L + v)), 0.0), 14.0) * 0.1;

    vec3 C = normalize(vec3(0.45, -0.7, 0.35));
    float caustic = pow(max(dot(n, C), 0.0), 7.0) * 0.22;

    // 选中时：整颗球泛起一层白光，边缘更亮，强度随时间一闪一闪
    float glowRim = pow(1.0 - ndv, 1.8) * 1.6;
    vec3 col = vec3(1.0) * uGlow * (0.18 + glowRim)
             + uRim * rim
             + vec3(1.0) * (mainArc * 1.15 + sheen) * front
             + vec3(0.85, 0.92, 1.0) * (backArc * 0.45 + caustic) * front;
    // 透明度跟着亮度走：没有光的地方完全透明，不会把网页背景挡成黑色
    gl_FragColor = vec4(col, clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0));
  }
`

function GlassShell({ selected }: { selected: boolean }) {
  const uniforms = useMemo(
    () => ({
      uRim: { value: new THREE.Color('#d6e4ff') },
      uRimStrength: { value: 0.85 },
      uGlow: { value: 0 },
    }),
    [],
  )
  const mat = useRef<THREE.ShaderMaterial>(null)
  // 选中后白光呼吸闪烁；取消选中时白光慢慢退掉
  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime
    const flicker = 0.55 + 0.3 * Math.sin(t * 3.2) + 0.15 * Math.sin(t * 7.3)
    const target = selected ? flicker : 0
    const glow = mat.current?.uniforms.uGlow
    if (glow) glow.value = THREE.MathUtils.damp(glow.value, target, 6, dt)
  })
  return (
    <mesh>
      <sphereGeometry args={[SPHERE_R, 96, 64]} />
      <shaderMaterial
        ref={mat}
        vertexShader={glassVertex}
        fragmentShader={glassFragment}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        blending={THREE.CustomBlending}
        blendSrc={THREE.OneFactor}
        blendDst={THREE.OneFactor}
      />
    </mesh>
  )
}

const sway = new THREE.Euler()
const swayQ = new THREE.Quaternion()
const parentQ = new THREE.Quaternion()

function Ball({
  node,
  position,
  selected,
  onSelect,
  hoverCountRef,
}: {
  node: GraphNode
  position: THREE.Vector3
  selected: boolean
  onSelect: (id: string) => void
  hoverCountRef: React.RefObject<number>
}) {
  const group = useRef<THREE.Group>(null)
  const inner = useRef<THREE.Group>(null)
  const [hovered, setHovered] = useState(false)
  const phase = useMemo(() => nodeHue(node.id) / 57, [node.id])

  // 每一帧：整颗球大体朝向镜头，里面的照片球再轻轻左右上下摆，轻轻浮动，悬停或选中时放大一点
  useFrame(({ camera, clock }, dt) => {
    const g = group.current
    if (!g) return
    const t = clock.elapsedTime
    // 整团在转，所以要先抵消外层的旋转，球才能始终正对镜头
    g.parent?.getWorldQuaternion(parentQ)
    g.quaternion.copy(parentQ.invert().multiply(camera.quaternion))
    g.position.set(position.x, position.y + Math.sin(t * 0.8 + phase) * 0.05, position.z)
    const target = hovered || selected ? 1.18 : 1
    g.scale.setScalar(THREE.MathUtils.damp(g.scale.x, target, 8, dt))
    if (inner.current) {
      sway.set(Math.sin(t * 0.27 + phase * 1.3) * 0.14, Math.sin(t * 0.35 + phase) * 0.38, 0)
      inner.current.quaternion.slerp(swayQ.setFromEuler(sway), 0.2)
    }
  })

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    if (e.delta > CLICK_MOVE_PX) return
    onSelect(node.id)
  }

  // Agent 带回的节点有图就和普通照片一样显示，没找到图才用 Agent 光球
  const isAgent = !node.preview_url

  return (
    <group ref={group} position={position}>
      <group ref={inner}>
        {isAgent ? (
          <AgentCore id={node.id} />
        ) : (
          <PhotoSphere url={node.preview_url!} />
        )}
      </group>

      {/* 这层看不见的球只负责接鼠标：点击、悬停 */}
      <mesh
        onClick={handleClick}
        onPointerOver={(e) => {
          e.stopPropagation()
          setHovered(true)
          hoverCountRef.current += 1
          document.body.style.cursor = 'pointer'
        }}
        onPointerOut={() => {
          setHovered(false)
          hoverCountRef.current = Math.max(0, hoverCountRef.current - 1)
          document.body.style.cursor = ''
        }}
      >
        <sphereGeometry args={[SPHERE_R, 24, 16]} />
        <meshBasicMaterial visible={false} />
      </mesh>

      <GlassShell selected={selected} />

      {hovered && node.title && (
        <Html position={[0, -SPHERE_R - 0.18, 0]} center style={{ pointerEvents: 'none' }}>
          <div className="graph3d_label">{node.title}</div>
        </Html>
      )}
    </group>
  )
}

// 连线：比默认的 1 像素细线稍粗一点
function Links({ edges, positions }: { edges: GraphEdge[]; positions: Map<string, THREE.Vector3> }) {
  const points = useMemo(() => {
    const pts: THREE.Vector3[] = []
    for (const e of edges) {
      const a = positions.get(e.source)
      const b = positions.get(e.target)
      if (a && b) pts.push(a, b)
    }
    return pts
  }, [edges, positions])
  if (points.length === 0) return null
  return <Line points={points} segments color="#ffffff" lineWidth={1.15} transparent opacity={0.4} depthWrite={false} />
}

// 流光：不是一颗颗小圆点，而是线本身被一段柔和的光点亮，沿线流过去。
// 每条线画成一条始终正对镜头的细带子，带子中间亮、两边虚；光的前端最亮，后面拖一段渐淡的尾巴；
// 走的时候先快后慢，到头时慢慢熄掉。每条线各走各的节奏，平均十几秒才流一次。
const FLOW_WIDTH_PX = 7

const flowVertex = /* glsl */ `
  attribute vec3 aStart;
  attribute vec3 aEnd;
  attribute float aSide;
  attribute float aAlong;
  attribute float aSeed;
  uniform vec2 uResolution;
  uniform float uWidth;
  varying float vAlong;
  varying float vSide;
  varying float vSeed;
  void main() {
    vec4 cs = projectionMatrix * modelViewMatrix * vec4(aStart, 1.0);
    vec4 ce = projectionMatrix * modelViewMatrix * vec4(aEnd, 1.0);
    vec2 ss = cs.xy / cs.w * uResolution;
    vec2 se = ce.xy / ce.w * uResolution;
    vec2 dir = normalize(se - ss);
    vec2 normal = vec2(-dir.y, dir.x);
    vec4 c = mix(cs, ce, aAlong);
    c.xy += normal * aSide * uWidth / uResolution * c.w;
    gl_Position = c;
    vAlong = aAlong;
    vSide = aSide;
    vSeed = aSeed;
  }
`
const flowFragment = /* glsl */ `
  uniform float uTime;
  varying float vAlong;
  varying float vSide;
  varying float vSeed;
  void main() {
    // 每条线自己的周期：12 到 30 秒流一次，其中约 2.6 秒在走
    float period = 12.0 + vSeed * 18.0;
    float local = mod(uTime + vSeed * 97.0, period);
    float run = 2.6;
    if (local > run) discard;
    float k = local / run;
    // 先快后慢：位置用缓出曲线，头可以略微冲出线外再收，保证尾巴能完整走完
    float head = 1.0 - pow(1.0 - k, 2.2);
    head = head * 1.35 - 0.1;
    // 一半的线反着流
    float along = fract(vSeed * 7.31) > 0.5 ? vAlong : 1.0 - vAlong;
    float d = head - along;
    // 前端很短很亮，后面拖一段长尾巴
    float lit = d >= 0.0 ? exp(-d * 9.0) : exp(-d * d * 900.0);
    // 整体淡入淡出
    float env = smoothstep(0.0, 0.15, k) * (1.0 - smoothstep(0.7, 1.0, k));
    // 带子横向：中间亮，两边虚
    float across = exp(-vSide * vSide * 3.5);
    float a = lit * env * across * 0.55;
    gl_FragColor = vec4(vec3(0.9, 0.95, 1.0) * a, a);
  }
`

function FlowLights({ edges, positions }: { edges: GraphEdge[]; positions: Map<string, THREE.Vector3> }) {
  const geometry = useMemo(() => {
    const start: number[] = []
    const end: number[] = []
    const side: number[] = []
    const along: number[] = []
    const seed: number[] = []
    const index: number[] = []
    // 每条线切成 24 小段，让光沿线的明暗过渡足够平滑
    const SEG = 24
    let v = 0
    edges.forEach((e, i) => {
      const a = positions.get(e.source)
      const b = positions.get(e.target)
      if (!a || !b) return
      const sd = (Math.sin(i * 12.9898 + 78.233) * 43758.5453) % 1
      const s0 = Math.abs(sd)
      for (let j = 0; j <= SEG; j++) {
        for (const sgn of [-1, 1]) {
          start.push(a.x, a.y, a.z)
          end.push(b.x, b.y, b.z)
          side.push(sgn)
          along.push(j / SEG)
          seed.push(s0)
        }
        if (j < SEG) {
          const o = v + j * 2
          index.push(o, o + 1, o + 2, o + 1, o + 3, o + 2)
        }
      }
      v += (SEG + 1) * 2
    })
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(start, 3))
    g.setAttribute('aStart', new THREE.Float32BufferAttribute(start, 3))
    g.setAttribute('aEnd', new THREE.Float32BufferAttribute(end, 3))
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1))
    g.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1))
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1))
    g.setIndex(index)
    return g
  }, [edges, positions])

  const size = useThree((st) => st.size)
  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uWidth: { value: FLOW_WIDTH_PX },
    }),
    [],
  )
  const mat = useRef<THREE.ShaderMaterial>(null)
  useFrame(({ clock }) => {
    const m = mat.current
    if (!m) return
    m.uniforms.uTime.value = clock.elapsedTime
    // 屏幕尺寸的一半，用来把带子宽度换算成像素
    m.uniforms.uResolution.value.set(size.width / 2, size.height / 2)
  })

  return (
    <mesh geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        ref={mat}
        vertexShader={flowVertex}
        fragmentShader={flowFragment}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        side={THREE.DoubleSide}
        blending={THREE.CustomBlending}
        blendSrc={THREE.OneFactor}
        blendDst={THREE.OneFactor}
      />
    </mesh>
  )
}

// 整团的自转：不再匀速绕一根轴转，而是转轴自己慢慢飘，速度一阵快一阵慢，像有人时不时轻推一下。
// 选中某颗球时停下自转，整团平滑地转过来，把这颗球送到正对镜头的最前面
const spinAxis = new THREE.Vector3()
const spinQ = new THREE.Quaternion()
const worldPos = new THREE.Vector3()
const toCamera = new THREE.Vector3()
const turnQ = new THREE.Quaternion()

// 出图用的固定姿态：整团的朝向（四元数）和镜头离中心的距离。
// 给作品集导出透明底图时，在浏览器里设 window.__kandoPose，整团就停在这个角度不再转；平时没人设，不影响任何行为
// t 是动画时间（秒）：球的浮动和照片的轻微摆动都跟着时间走，定住它画面才完全静止
type FixedPose = { q: [number, number, number, number]; dist: number; t?: number }
type PoseWindow = Window & {
  __kandoPose?: FixedPose
  __kandoPositions?: Record<string, [number, number, number]>
}

function Cloud({
  focus,
  hoverCountRef,
  positions,
  children,
}: {
  focus: THREE.Vector3 | null
  positions: Map<string, THREE.Vector3>
  hoverCountRef: React.RefObject<number>
  children: React.ReactNode
}) {
  const group = useRef<THREE.Group>(null)
  // 鼠标停在某颗球上时整团慢慢停下，方便点中；移开后再慢慢转起来
  const spinFactor = useRef(1)
  const target = useRef<THREE.Quaternion | null>(null)
  const lastFocus = useRef<THREE.Vector3 | null>(null)

  useFrame(({ clock, camera }, dt) => {
    const g = group.current
    if (!g) return
    const step = Math.min(dt, 0.05)

    const w = window as PoseWindow
    if (!w.__kandoPositions) {
      w.__kandoPositions = Object.fromEntries([...positions].map(([id, p]) => [id, [p.x, p.y, p.z]]))
    }
    if (w.__kandoPose) {
      g.quaternion.set(...w.__kandoPose.q)
      camera.position.set(0, 0, w.__kandoPose.dist)
      camera.lookAt(0, 0, 0)
      if (w.__kandoPose.t !== undefined) clock.elapsedTime = w.__kandoPose.t
      return
    }

    if (focus && focus.lengthSq() > 1e-6) {
      // 刚选中（或换了一颗）：算出「把这颗球转到镜头方向」需要的整体朝向，只算一次
      if (lastFocus.current !== focus) {
        lastFocus.current = focus
        worldPos.copy(focus).applyQuaternion(g.quaternion).normalize()
        toCamera.copy(camera.position).normalize()
        turnQ.setFromUnitVectors(worldPos, toCamera)
        target.current = turnQ.clone().multiply(g.quaternion)
      }
      if (target.current) g.quaternion.slerp(target.current, 1 - Math.exp(-4 * step))
      return
    }

    lastFocus.current = null
    target.current = null
    const t = clock.elapsedTime
    spinAxis.set(Math.sin(t * 0.13) * 0.9, 1, Math.sin(t * 0.09 + 1.3) * 0.8).normalize()
    // 平时很慢，隔一阵会有一次加速再缓缓慢下来
    const burst = Math.pow(Math.max(0, Math.sin(t * 0.42 + Math.sin(t * 0.17) * 1.8)), 6)
    spinFactor.current = THREE.MathUtils.damp(spinFactor.current, hoverCountRef.current > 0 ? 0 : 1, 5, step)
    const speed = (0.06 + burst * 0.75) * spinFactor.current
    g.quaternion.premultiply(spinQ.setFromAxisAngle(spinAxis, speed * step))
  })
  return <group ref={group}>{children}</group>
}

export default function ThemeGraph3D({
  nodes,
  edges,
  selectedId,
  onSelect,
  onBackgroundClick,
}: {
  nodes: GraphNode[]
  edges: GraphEdge[]
  selectedId: string | null
  onSelect: (id: string) => void
  onBackgroundClick: () => void
}) {
  const positions = useMemo(() => layout3D(nodes, edges), [nodes, edges])
  const hoverCountRef = useRef(0)

  return (
    <Canvas
      camera={{ position: [0, 0, 8], fov: 45 }}
      dpr={[1, 2]}
      gl={{ alpha: true, antialias: true }}
      onPointerMissed={onBackgroundClick}
    >
      {/* 等所有照片都加载好，整团球连同照片一起出现，不会先露出空的玻璃球 */}
      <Suspense fallback={null}>
      <Cloud
        focus={selectedId ? positions.get(selectedId) ?? null : null}
        hoverCountRef={hoverCountRef}
        positions={positions}
      >
        <Links edges={edges} positions={positions} />
        <FlowLights edges={edges} positions={positions} />
        {nodes.map((nd) => (
          <Ball
            key={nd.id}
            node={nd}
            position={positions.get(nd.id)!}
            selected={selectedId === nd.id}
            onSelect={onSelect}
            hoverCountRef={hoverCountRef}
          />
        ))}
      </Cloud>
      </Suspense>

      <OrbitControls
        enablePan={false}
        enableDamping
        dampingFactor={0.06}
        rotateSpeed={0.7}
        minDistance={4}
        maxDistance={14}
      />
    </Canvas>
  )
}
