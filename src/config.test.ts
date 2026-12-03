import { describe, expect, it } from 'vitest'

import { Config, DEFAULT_CONFIG } from './config.js'

describe('plugin config', () => {
  it('enables the tool with no summary instruction by default', () => {
    expect(DEFAULT_CONFIG).toEqual({ enabled: true, summaryInstruction: '' })
  })

  it('fills both fields into an empty configuration object', () => {
    const empty = {} as Parameters<typeof Config>[0]
    expect(Config(empty)).toEqual({ enabled: true, summaryInstruction: '' })
  })

  it('keeps an explicit disabled flag', () => {
    expect(Config({ enabled: false })).toEqual({ enabled: false, summaryInstruction: '' })
  })

  it('keeps an explicit summary instruction', () => {
    expect(Config({ summaryInstruction: 'keep exact field names' })).toEqual({
      enabled: true,
      summaryInstruction: 'keep exact field names',
    })
  })
})
