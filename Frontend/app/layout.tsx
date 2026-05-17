import type { Metadata } from 'next'
import './globals.css'
import Sidebar from '@/components/Sidebar'

export const metadata: Metadata = {
  title: 'Kando',
  description: 'Kando space',
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="zh-CN">
      <body>
        <iframe className="background-iframe" src="/背景.html" title="background" />
        <Sidebar />
        {children}
      </body>
    </html>
  )
}
