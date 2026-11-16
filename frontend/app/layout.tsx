import type { Metadata } from 'next'
import localFont from 'next/font/local'
import './globals.css'
import Sidebar from '@/components/layout/Sidebar'
import StartAtMindspace from '@/components/layout/StartAtMindspace'
import BackgroundMusic from '@/components/layout/BackgroundMusic'
import MindspaceLayer from '@/components/mindspace/MindspaceLayer'
import BackgroundGui from '@/components/mindspace/BackgroundGui'
import HandTracker from '@/components/gesture/HandTracker'
import FluidFeedback from '@/components/gesture/FluidFeedback'
import EdgeRim from '@/components/gesture/EdgeRim'
import MaterialDetail from '@/components/detail/MaterialDetail'
import OnboardingChoreographer from '@/components/mindspace/OnboardingChoreographer'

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
        <StartAtMindspace />
        <OnboardingChoreographer />
        <Sidebar />
        <BackgroundMusic />
        <MindspaceLayer />
        <BackgroundGui />
        <HandTracker />
        <FluidFeedback />
        <EdgeRim />
        <MaterialDetail />
        {children}
      </body>
    </html>
  )
}
