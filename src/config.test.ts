import { describe, expect, it } from 'vitest'

import { Config, DEFAULT_CONFIG } from './config.js'

describe('plugin config', () => {
  it('enables the tool and keeps summary guidance empty by default', () => {
    expect(DEFAULT_CONFIG).toEqual({
      enabled: true,
      summaryInstruction: '',
    })
  })

  it('fills defaults into an empty configuration object', () => {
    const empty = {} as Parameters<typeof Config>[0]
    const config = Config(empty)
    expect(config.enabled).toBe(true)
    expect(config.summaryInstruction).toBe('')
  })

  it('keeps explicit overrides', () => {
    const config = Config({
      enabled: false,
      summaryInstruction: 'keep exact field names',
    })
    expect(config.enabled).toBe(false)
    expect(config.summaryInstruction).toBe('keep exact field names')
  })
})
