import { describe, expect, it } from 'vitest'

import { Config, DEFAULT_CONFIG, DEFAULT_PROMPT_INSTRUCTION, DEFAULT_PROMPT_ORDERS, readLive } from './config.js'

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
    const config = Config(empty)
    expect(config.enabled).toBe(true)
    expect(config.summaryInstruction).toBe('')
    expect(readLive<string>(config.promptInstruction, '')).toBe(DEFAULT_PROMPT_INSTRUCTION)
    expect(readLive<number[]>(config.promptOrders, [])).toEqual(DEFAULT_PROMPT_ORDERS)
  })

  it('keeps explicit overrides', () => {
    const config = Config({
      enabled: false,
      summaryInstruction: 'keep exact field names',
      promptInstruction: 'compact often',
      promptOrders: [500],
    })
    expect(config.enabled).toBe(false)
    expect(config.summaryInstruction).toBe('keep exact field names')
    expect(readLive<string>(config.promptInstruction, '')).toBe('compact often')
    expect(readLive<number[]>(config.promptOrders, [])).toEqual([500])
  })
})
