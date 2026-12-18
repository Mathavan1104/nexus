import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { TRPCReactProvider } from '../lib/trpc.tsx'
import { AppShell } from '../components/AppShell.tsx'
import './globals.css'

export const metadata: Metadata = {
  title: 'NEXUS',
  description: 'The AI Operating System for thinking, learning, executing, and building businesses',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <body>
        <TRPCReactProvider>
          <AppShell>{children}</AppShell>
        </TRPCReactProvider>
      </body>
    </html>
  )
}
