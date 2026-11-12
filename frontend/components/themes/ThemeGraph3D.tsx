'use client'

// 主题图谱的 3D 版本：每张图是一个会反光的球，球之间按相似关系连线，整团慢慢自转。
// 球永远把图片那一面朝向镜头，所以转起来也能看清缩略图。

import { Suspense, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useLoader, type ThreeEvent } from '@react-three/fiber'
import { Environment, Html, Lightformer, OrbitControls } from '@react-three/drei'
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

// 第二步：把图片贴到球的正面。
// 球朝镜头那半边正好显示整张图（裁成正方形），边缘会像鱼眼一样弯过去，有立体感。
// 后端给的是 8000 端口的图片地址，WebGL 贴图跨端口会被浏览器拦，改走前端自己的同源图片通道（Mindspace 也用这条）
function toSameOrigin(url: string): string {
  return url.replace(/^https?:\/\/[^/]+\/static\/(images|uploads)\//, (_m, kind: string) =>
    `/api/img/${kind === 'images' ? 'materials' : 'uploads'}/`,
  )
}

function useSphereTexture(url: string) {
  const tex = useLoader(THREE.TextureLoader, toSameOrigin(url))
  return useMemo(() => {
    const t = tex.clone()
    const img = t.image as { width: number; height: number }
    const cw = img.width > img.height ? img.height / img.width : 1
    const ch = img.height > img.width ? img.width / img.height : 1
    t.wrapS = THREE.MirroredRepeatWrapping
    t.repeat.set(cw * 2, ch)
    t.offset.set(0.5 - cw * 0.5, (1 - ch) / 2)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 8
    t.needsUpdate = true
    return t
  }, [tex])
}

function nodeHue(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return Math.abs(h) % 360
}

function ImageMaterial({ url }: { url: string }) {
  const map = useSphereTexture(url)
  return (
    <meshPhysicalMaterial
      map={map}
      roughness={0.32}
      metalness={0}
      clearcoat={1}
      clearcoatRoughness={0.15}
      envMapIntensity={0.9}
    />
  )
}

// Agent 生成的节点没有图片，用一个会发光的渐变色球表示
function AgentMaterial({ id }: { id: string }) {
  const color = useMemo(() => new THREE.Color(`hsl(${nodeHue(id)}, 80%, 62%)`), [id])
  return (
    <meshPhysicalMaterial
      color={color}
      emissive={color}
      emissiveIntensity={0.55}
      roughness={0.2}
      clearcoat={1}
      transmission={0.2}
    />
  )
}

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
  const [hovered, setHovered] = useState(false)
  const phase = useMemo(() => nodeHue(node.id) / 57, [node.id])

  // 每一帧：球的正面转向镜头，轻轻上下浮动，悬停或选中时放大一点
  useFrame(({ camera, clock }, dt) => {
    const g = group.current
    if (!g) return
    g.quaternion.copy(camera.quaternion)
    g.position.set(position.x, position.y + Math.sin(clock.elapsedTime * 0.8 + phase) * 0.05, position.z)
    const target = hovered || selected ? 1.18 : 1
    const s = THREE.MathUtils.damp(g.scale.x, target, 8, dt)
    g.scale.setScalar(s)
  })

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation()
    if (e.delta > CLICK_MOVE_PX) return
    onSelect(node.id)
  }

  const isAgent = node.type === 'agent_expansion'

  return (
    <group ref={group} position={position}>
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
        <sphereGeometry args={[SPHERE_R, 64, 48]} />
        {isAgent || !node.preview_url ? (
          <AgentMaterial id={node.id} />
        ) : (
          <Suspense fallback={<meshStandardMaterial color="#333" />}>
            <ImageMaterial url={node.preview_url} />
          </Suspense>
        )}
      </mesh>

      {/* 选中时外面套一圈金色光边 */}
      {selected && (
        <mesh scale={1.07}>
          <sphereGeometry args={[SPHERE_R, 48, 32]} />
          <meshBasicMaterial color="#f6c453" side={THREE.BackSide} />
        </mesh>
      )}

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
      <ambientLight intensity={0.35} />
      <directionalLight position={[4, 5, 6]} intensity={1.4} />
      <directionalLight position={[-5, -2, -4]} intensity={0.4} color="#8fa8ff" />

      {/* 用几块虚拟灯板做反射环境，球面上会出现柔和的高光，不需要下载外部贴图 */}
      <Environment resolution={256}>
        <Lightformer form="rect" intensity={2.2} position={[0, 4, 5]} scale={[8, 3, 1]} />
        <Lightformer form="rect" intensity={0.8} color="#9db4ff" position={[-6, 0, 2]} scale={[3, 6, 1]} />
        <Lightformer form="ring" intensity={1.2} color="#ffd6f0" position={[6, -2, 3]} scale={3} />
      </Environment>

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
        autoRotate
        autoRotateSpeed={0.6}
        minDistance={4}
        maxDistance={14}
      />
    </Canvas>
  )
}
