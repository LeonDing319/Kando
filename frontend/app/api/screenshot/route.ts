import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

export const dynamic = 'force-dynamic'

const run = promisify(execFile)
const DIR = path.join(os.homedir(), 'Desktop', 'Kando截图')

// Capture the given screen rectangle (in screen points) with macOS screencapture.
// Without -x it plays the system shutter sound. Output keeps native pixels (2x on Retina).
export async function POST(req: Request) {
  const { x, y, w, h } = await req.json()
  await fs.mkdir(DIR, { recursive: true })
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  const name = `截图_${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`
  const rect = [x, y, w, h].map(Math.round).join(',')
  await run('screencapture', ['-R', rect, '-t', 'png', path.join(DIR, name)])
  return Response.json({ file: name })
}
