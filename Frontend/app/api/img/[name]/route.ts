import fs from 'node:fs/promises'
import path from 'node:path'
import type { NextRequest } from 'next/server'

const IMAGE_DIR = path.join(process.cwd(), '..', 'materials', 'images')

const mimes: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ name: string }> },
) {
  const { name } = await ctx.params

  if (name.includes('/') || name.includes('\\') || name.includes('..')) {
    return new Response('bad name', { status: 400 })
  }

  const ext = path.extname(name).toLowerCase()
  const mime = mimes[ext]
  if (!mime) {
    return new Response('not image', { status: 404 })
  }

  try {
    const bytes = await fs.readFile(path.join(IMAGE_DIR, name))
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': mime,
        'Cache-Control': 'public, max-age=3600',
      },
    })
  } catch {
    return new Response('not found', { status: 404 })
  }
}
