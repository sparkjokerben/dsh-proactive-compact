import { describe, expect, it } from 'vitest'

import { Config, DEFAULT_CONFIG, DEFAULT_PROMPT_INSTRUCTION, DEFAULT_PROMPT_ORDERS } from './config.js'

describe('plugin config', () => {
  it('enables the tool and aggressive prompt guidance by default', () => {
    expect(DEFAULT_CONFIG).toEqual({
      enabled: true,
      summaryInstruction: '',
      promptInstruction: DEFAULT_PROMPT_INSTRUCTION,
      promptOrders: DEFAULT_PROMPT_ORDERS,
    })
  })

  it('fills defaults into an empty configuration object', () => {
    const empty = {} as Parameters<typeof Config>[0]
    expect(Config(empty)).toEqual(DEFAULT_CONFIG)
  })

  it('keeps explicit overrides', () => {
    expect(Config({
      enabled: false,
      summaryInstruction: 'keep exact field names',
      promptInstruction: 'compact often',
      promptOrders: [500],
    })).toEqual({
      enabled: false,
      summaryInstruction: 'keep exact field names',
      promptInstruction: 'compact often',
      promptOrders: [500],
    })
  })
})
