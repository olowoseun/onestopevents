import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

/**
 * Public base URL of the S3/R2 bucket or CDN that serves uploaded media, when media isn't
 * served through Payload's `/api/media/file/...` route (e.g. `https://media.example.com`).
 */
const mediaRemotePatterns = (): URL[] => {
  const base = process.env.MEDIA_PUBLIC_BASE_URL
  if (!base) return []
  const url = new URL(base)
  return [new URL(`${url.origin}${url.pathname.replace(/\/$/, '')}/**`)]
}

const nextConfig: NextConfig = {
  // E2E runs its own dev server (playwright.config.ts) next to yours; Next allows one dev
  // server per build directory, so it builds into a separate one.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  images: {
    localPatterns: [
      {
        pathname: '/api/media/file/**',
      },
    ],
    remotePatterns: mediaRemotePatterns(),
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
  turbopack: {
    root: path.resolve(dirname),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
