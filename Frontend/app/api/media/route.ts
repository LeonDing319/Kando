import fs from 'node:fs/promises'
import path from 'node:path'
import { imageSize } from 'image-size'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const IMAGE_DIR = path.join(process.cwd(), '..', 'Image')
const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif'])

export async function GET() {
  let names: string[]
  try {
    names = await fs.readdir(IMAGE_DIR)
  } catch {
    return Response.json([], { headers: { 'Cache-Control': 'no-store' } })
  }

  const items: { url: string; width: number; height: number }[] = []
  for (const name of names) {
    const ext = path.extname(name).slice(1).toLowerCase()
    if (!imageExts.has(ext)) continue
    try {
      const bytes = await fs.readFile(path.join(IMAGE_DIR, name))
      const dim = imageSize(new Uint8Array(bytes))
      if (!dim.width || !dim.height) continue
      items.push({
        url: `/api/img/${encodeURIComponent(name)}`,
        width: dim.width,
        height: dim.height,
      })
    } catch {
      continue
    }
  }

  return Response.json(items, { headers: { 'Cache-Control': 'no-store' } })
}
