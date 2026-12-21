import { Buffer } from 'buffer'
import process from 'process/browser'

// circomlibjs evaluates its Node-compatible crypto dependencies on import.
export function loadCircom() {
  globalThis.Buffer ??= Buffer
  globalThis.process ??= process
  return import('./circom-primitives')
}
