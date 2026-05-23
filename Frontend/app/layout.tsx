import fs from 'node:fs'
import path from 'node:path'
import { imageSize } from 'image-size'
import type { Metadata } from 'next'
import localFont from 'next/font/local'
import './globals.css'
import Sidebar from '@/components/Sidebar'
import MindspaceLayer from '@/components/MindspaceLayer'
import BackgroundGui from '@/components/BackgroundGui'
import HandTracker from '@/components/mediapipe/HandTracker'

const blueSky = localFont({
  src: [
    { path: './fonts/BlueSkyStandard-Light.ttf', weight: '300', style: 'normal' },
    { path: './fonts/BlueSkyStandard-LightItalic.ttf', weight: '300', style: 'italic' },
    { path: './fonts/BlueSkyStandard-Regular.ttf', weight: '400', style: 'normal' },
    { path: './fonts/BlueSkyStandard-RegularItalic.ttf', weight: '400', style: 'italic' },
    { path: './fonts/BlueSkyStandard-Bold.ttf', weight: '700', style: 'normal' },
    { path: './fonts/BlueSkyStandard-BoldItalic.ttf', weight: '700', style: 'italic' },
  ],
  variable: '--font-blue-sky',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Kando',
  description: 'Kando space',
}

const imageExts = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif'])

function getMedia() {
  const dir = path.join(process.cwd(), '..', 'Image')
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const items: { url: string; width: number; height: number }[] = []
  for (const name of names) {
    const ext = path.extname(name).slice(1).toLowerCase()
    if (!imageExts.has(ext)) continue
    try {
      const bytes = fs.readFileSync(path.join(dir, name))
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
  return items
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  const media = getMedia()
  return (
    <html lang="en" className={blueSky.variable}>
      <body>
        <iframe className="background-iframe" src="/背景.html" title="background" />
        <Sidebar />
        <MindspaceLayer media={media} />
        <BackgroundGui />
        <HandTracker />
        {children}
      </body>
    </html>
  )
}
