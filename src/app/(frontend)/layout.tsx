import React from 'react'
import './styles.css'

export const metadata = {
  title: 'OneStop Events',
  description: 'Event equipment hire: chairs, tables, canopies, cutlery and cooking gear.',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB">
      <body>
        <main>{children}</main>
      </body>
    </html>
  )
}
