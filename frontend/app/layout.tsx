import type { Metadata } from 'next'
import localFont from 'next/font/local'
import './globals.css'
import Sidebar from '@/components/Sidebar'
import MindspaceLayer from '@/components/MindspaceLayer'
import BackgroundGui from '@/components/BackgroundGui'
import HandTracker from '@/components/mediapipe/HandTracker'
import FluidFeedback from '@/components/mediapipe/FluidFeedback'
import MaterialDetail from '@/components/MaterialDetail'
import OnboardingChoreographer from '@/components/OnboardingChoreographer'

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

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en" className={blueSky.variable}>
      <body>
        <iframe className="background-iframe" src="/background.html" title="background" />
        <OnboardingChoreographer />
        <Sidebar />
        <MindspaceLayer />
        <BackgroundGui />
        <HandTracker />
        <FluidFeedback />
        <MaterialDetail />
        {children}
      </body>
    </html>
  )
}
