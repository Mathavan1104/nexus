import type { NextConfig } from 'next'

const config: NextConfig = {
  /**
   * The workspace packages ship TypeScript source, not built JS — NEXUS has no build step
   * (ADR-018), so Next compiles them itself. Without this, importing @nexus/ui from a
   * client component fails at build time with an unparsed `.ts` file.
   */
  transpilePackages: ['@nexus/ui', '@nexus/core', '@nexus/api', '@nexus/db'],

  serverExternalPackages: ['better-sqlite3', '@prisma/client', '@prisma/adapter-better-sqlite3'],

  /**
   * `serverExternalPackages` alone is not enough here.
   *
   * `@nexus/db` is in `transpilePackages` (it ships TypeScript, not built JS), so webpack
   * follows its imports — and pulls better-sqlite3's require-graph into the bundle with
   * it. Once bundled, the native module's internal `require('path')` resolves to a
   * browser-ish stub whose `dirname()` returns undefined, and the failure surfaces deep
   * inside the constructor as "Cannot read properties of undefined (reading 'indexOf')"
   * — with a valid filename right there in the arguments.
   *
   * Marking it a true webpack external makes Node load it, so its builtins are real.
   */
  webpack: (config, { isServer }) => {
    if (isServer) {
      const externals = Array.isArray(config.externals) ? config.externals : [config.externals]
      config.externals = [...externals.filter(Boolean), 'better-sqlite3']
    }
    return config
  },

  typescript: {
    // `pnpm verify` runs tsc across every package; letting `next build` repeat it doubles
    // the slowest step for no extra signal.
    ignoreBuildErrors: true,
  },
  eslint: { ignoreDuringBuilds: true },

  // Nothing in NEXUS may phone home (ADR-000). Next's telemetry is disabled by the
  // postinstall script; this stops the build embedding any remote asset host.
  images: { unoptimized: true },
}

export default config
