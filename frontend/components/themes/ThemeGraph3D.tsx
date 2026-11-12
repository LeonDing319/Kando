'use client'

// 主题图谱的 3D 版本：每张图是一个会反光的球，球之间按相似关系连线，整团慢慢自转。
// 球永远把图片那一面朝向镜头，所以转起来也能看清缩略图。

import { Suspense, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useLoader, type ThreeEvent } from '@react-three/fiber'
import { Html, OrbitControls } from '@react-three/drei'
import * as THREE from 'three'

export type GraphNode = {
  id: string
  type: string | null
  preview_url: string | null
  title: string
}

export type GraphEdge = { source: string; target: string }

const SPHERE_R = 0.42
const CLOUD_R = 2.4
const CLICK_MOVE_PX = 5

// 第一步：算每个球在空间里的位置。
// 先把球均匀撒在一个球面上，再反复做三件事：球和球互相推开，有连线的互相拉近，所有球往中心收一点。
function layout3D(nodes: GraphNode[], edges: GraphEdge[]): Map<string, THREE.Vector3> {
  const n = nodes.length
  const pos = nodes.map((_, i) => {
    const y = n === 1 ? 0 : 1 - (i / (n - 1)) * 2
    const r = Math.sqrt(1 - y * y)
    const a = i * Math.PI * (3 - Math.sqrt(5))
    return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r).multiplyScalar(CLOUD_R)
  })
  const index = new Map(nodes.map((nd, i) => [nd.id, i]))
  const pairs = edges
    .map((e) => [index.get(e.source), index.get(e.target)] as const)
    .filter((p): p is readonly [number, number] => p[0] !== undefined && p[1] !== undefined)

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
    for (const [a, b] of pairs) {
      tmp.subVectors(pos[b], pos[a])
      const d = tmp.length()
      tmp.multiplyScalar(((d - 1.6) / Math.max(d, 0.01)) * 0.08)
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
// 四层光叠在一起：轮廓亮边、左上角一个锐利高光点、同方向一片柔和反光、右下角一圈焦散光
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
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    vec3 n = normalize(vN);
    vec3 v = normalize(vV);
    float ndv = clamp(dot(n, v), 0.0, 1.0);
    float rim = pow(1.0 - ndv, 2.6) * uRimStrength;

    vec3 L = normalize(vec3(-0.55, 0.65, 0.6));
    vec3 h = normalize(L + v);
    float glint = pow(max(dot(n, h), 0.0), 260.0) * 2.2;
    float sheen = pow(max(dot(n, h), 0.0), 18.0) * 0.12;

    vec3 C = normalize(vec3(0.45, -0.7, 0.35));
    float caustic = pow(max(dot(n, C), 0.0), 7.0) * 0.28;

    vec3 col = uRim * rim + vec3(1.0) * (glint + sheen) + vec3(0.85, 0.92, 1.0) * caustic;
    gl_FragColor = vec4(col, 1.0);
  }
`

function GlassShell({ selected }: { selected: boolean }) {
  const uniforms = useMemo(
    () => ({
      uRim: { value: new THREE.Color(selected ? '#f6c453' : '#d6e4ff') },
      uRimStrength: { value: selected ? 1.8 : 0.85 },
    }),
    [selected],
  )
  return (
    <mesh key={selected ? 'on' : 'off'}>
      <sphereGeometry args={[SPHERE_R, 96, 64]} />
      <shaderMaterial
        vertexShader={glassVertex}
        fragmentShader={glassFragment}
        uniforms={uniforms}
        transparent
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </mesh>
  )
}

const sway = new THREE.Euler()
const swayQ = new THREE.Quaternion()

function Ball({
  node,
  position,
  selected,
  onSelect,
}: {
  node: GraphNode
  position: THREE.Vector3
  selected: boolean
  onSelect: (id: string) => void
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
    g.quaternion.copy(camera.quaternion)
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

  const isAgent = node.type === 'agent_expansion' || !node.preview_url

  return (
    <group ref={group} position={position}>
      <group ref={inner}>
        {isAgent ? (
          <AgentCore id={node.id} />
        ) : (
          <Suspense fallback={null}>
            <PhotoSphere url={node.preview_url!} />
          </Suspense>
        )}
      </group>

      {/* 这层看不见的球只负责接鼠标：点击、悬停 */}
      <mesh
        onClick={handleClick}
        onPointerOver={(e) => {
          e.stopPropagation()
          setHovered(true)
          document.body.style.cursor = 'pointer'
        }}
        onPointerOut={() => {
          setHovered(false)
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

// 连线：一条条半透明细线，球浮动幅度很小，线就固定在球的中心位置
function Links({ edges, positions }: { edges: GraphEdge[]; positions: Map<string, THREE.Vector3> }) {
  const geometry = useMemo(() => {
    const pts: number[] = []
    for (const e of edges) {
      const a = positions.get(e.source)
      const b = positions.get(e.target)
      if (!a || !b) continue
      pts.push(a.x, a.y, a.z, b.x, b.y, b.z)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
    return g
  }, [edges, positions])

  return (
    <lineSegments geometry={geometry}>
      <lineBasicMaterial color="#ffffff" transparent opacity={0.22} depthWrite={false} />
    </lineSegments>
  )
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

  return (
    <Canvas
      camera={{ position: [0, 0, 8], fov: 45 }}
      dpr={[1, 2]}
      gl={{ alpha: true, antialias: true }}
      onPointerMissed={onBackgroundClick}
    >
      <Links edges={edges} positions={positions} />
      {nodes.map((nd) => (
        <Ball
          key={nd.id}
          node={nd}
          position={positions.get(nd.id)!}
          selected={selectedId === nd.id}
          onSelect={onSelect}
        />
      ))}

      <OrbitControls
        enablePan={false}
        enableDamping
        dampingFactor={0.06}
        rotateSpeed={0.7}
        autoRotate
        autoRotateSpeed={0.6}
        minDistance={4}
        maxDistance={14}
      />
    </Canvas>
  )
}
