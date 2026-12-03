import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outDir: 'lib',
  clean: true,
  dts: false,
  outExtensions: () => ({ js: '.js' }),
})
