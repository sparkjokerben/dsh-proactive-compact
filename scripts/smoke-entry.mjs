#!/usr/bin/env node
/**
 * Smoke-check the built ESM entry: expected exports and no runtime host-package imports.
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..')
const entry = join(packageDir, 'lib', 'index.js')

const plugin = await import(pathToFileURL(entry).href)
const source = await readFile(entry, 'utf8')
const manifest = JSON.parse(await readFile(join(packageDir, 'package.json'), 'utf8'))
const peers = new Set(Object.keys(manifest.peerDependencies ?? {}))
const problems = []

if (plugin.name !== 'proactive-compact') problems.push(`unexpected plugin name: ${String(plugin.name)}`)
if (!Array.isArray(plugin.inject) || !plugin.inject.includes('tools')) problems.push('inject must include "tools"')
if (typeof plugin.apply !== 'function') problems.push('apply must be exported')
if (plugin.Config === undefined) problems.push('Config must be exported')

const leaked = [...source.matchAll(/['"](@deepseek-ai\/dsh-[a-z0-9-]+)(?:\/[^'"]*)?['"]/g)]
  .map(match => match[1])
  .filter(name => !peers.has(name))
if (leaked.length > 0) problems.push(`undeclared host-package imports: ${[...new Set(leaked)].join(', ')}`)

const staticHostImports = [...source.matchAll(/\b(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"](@deepseek-ai\/dsh-[a-z0-9-]+)(?:\/[^'"]*)?['"]/g)]
  .map(match => match[1])
if (staticHostImports.length > 0) problems.push(`static host-package imports: ${[...new Set(staticHostImports)].join(', ')}`)

if (problems.length > 0) {
  console.error(`proactive-compact dist entry failed:\n- ${problems.join('\n- ')}`)
  process.exit(1)
}
console.log('proactive-compact dist entry OK')
