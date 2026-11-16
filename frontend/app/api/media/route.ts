import fs from 'node:fs/promises'
import path from 'node:path'
import { imageSize } from 'image-size'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const BACKEND_URL = 'http://127.0.0.1:8000'
// material address prefix -> folder on disk and image route segment
const IMAGE_SOURCES: { prefix: string; dir: string; route: string }[] = [
  { prefix: 'local://', dir: path.join(process.cwd(), '..', 'materials', 'images'), route: 'materials' },
  { prefix: 'upload://', dir: path.join(process.cwd(), '..', 'backend', 'data', 'uploads'), route: 'uploads' },
]

type BackendMaterial = {
  id: number | string
  url: string
  type: string | null
  preview_url: string | null
  title: string
  body: string
  theme_id?: string
}

type MediaOut = {
  id?: number | string
  url: string
  width: number
  height: number
  title?: string
  body?: string
  theme_id?: string
}

async function readDimensions(file: string): Promise<{ width: number; height: number } | null> {
  try {
    const bytes = await fs.readFile(file)
    const dim = imageSize(new Uint8Array(bytes))
    if (!dim.width || !dim.height) return null
    return { width: dim.width, height: dim.height }
  } catch {
    return null
  }
}

export async function GET() {
  let materials: BackendMaterial[] = []
  try {
    const res = await fetch(`${BACKEND_URL}/materials`, { cache: 'no-store' })
    if (res.ok) materials = await res.json()
  } catch {
    return Response.json([], { headers: { 'Cache-Control': 'no-store' } })
  }

  const items: MediaOut[] = []
  for (const m of materials) {
    // 用户收藏的图和 Agent 带回的节点图都放进 Mindspace
    if ((m.type !== 'image' && m.type !== 'agent_expansion') || !m.preview_url) continue
    const source = IMAGE_SOURCES.find((s) => m.url.startsWith(s.prefix))
    if (!source) continue
    const filename = m.url.slice(source.prefix.length)
    const dim = await readDimensions(path.join(source.dir, filename))
    if (!dim) continue
    items.push({
      id: m.id,
      url: `/api/img/${source.route}/${encodeURIComponent(filename)}`,
      width: dim.width,
      height: dim.height,
      title: m.title || '',
      body: m.body || '',
      theme_id: m.theme_id || '',
    })
  }

  return Response.json(items, { headers: { 'Cache-Control': 'no-store' } })
}
