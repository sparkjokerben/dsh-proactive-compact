import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/** Host limit for plugin metadata icons. */
const MAX_ICON_BYTES = 256 * 1024

describe('package metadata', () => {
  it('keeps the declared icon within the host limit', () => {
    const manifestPath = fileURLToPath(new URL('../package.json', import.meta.url))
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { icon?: string }
    expect(manifest.icon).toBeTypeOf('string')
    const iconPath = fileURLToPath(new URL(`../${manifest.icon}`, import.meta.url))
    expect(readFileSync(iconPath).byteLength).toBeLessThanOrEqual(MAX_ICON_BYTES)
  })
})
