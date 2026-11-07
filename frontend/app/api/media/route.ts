import fs from 'node:fs/promises'
import path from 'node:path'
import { imageSize } from 'image-size'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const BACKEND_URL = 'http://127.0.0.1:8000'
const IMAGE_DIR = path.join(process.cwd(), '..', 'materials', 'images')

type BackendMaterial = {
  id: number | string
  url: string
  type: string | null
  preview_url: string | null
  title: string
  body: string
}

type MediaOut = {
  id?: number | string
  url: string
  width: number
  height: number
  title?: string
  body?: string
}

async function readDimensions(filename: string): Promise<{ width: number; height: number } | null> {
  try {
    const bytes = await fs.readFile(path.join(IMAGE_DIR, filename))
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
    if (m.type !== 'image' || !m.preview_url) continue
    const filename = m.url.startsWith('local://') ? m.url.slice('local://'.length) : null
    if (!filename) continue
    const dim = await readDimensions(filename)
    if (!dim) continue
    items.push({
      id: m.id,
      url: `/api/img/${encodeURIComponent(filename)}`,
      width: dim.width,
      height: dim.height,
      title: m.title || '',
      body: m.body || '',
    })
  }

  return Response.json(items, { headers: { 'Cache-Control': 'no-store' } })
}
