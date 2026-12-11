import globals from 'globals'
import { defineConfig } from '../../tools/eslint/base.mjs'

export default [
  ...defineConfig(),
  { files: ['client.js'], languageOptions: { globals: { ...globals.browser } } },
]
