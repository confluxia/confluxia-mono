import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const frontend = fileURLToPath(new URL('../', import.meta.url))
const prover = join(frontend, 'prover')
const artifacts = process.env.CONFLUXIA_PROVER_DIR
  ? resolve(process.env.CONFLUXIA_PROVER_DIR)
  : join(prover, 'confluxia-groth16-v1')
const output = join(frontend, 'public/prover')
const checksums = new Map((await readFile(join(prover, 'SHA256SUMS'), 'utf8')).trim().split(/\r?\n/)
  .map((line) => line.trim().split(/\s+/).reverse()))

function compileCircuit(content) {
  const { templates, functions } = JSON.parse(content)
  const templateSources = Object.entries(templates).map(([name, source]) => `${JSON.stringify(name)}: (${source})`)
  const functionSources = Object.entries(functions).map(([name, { params, func }]) =>
    `${JSON.stringify(name)}: { params: ${JSON.stringify(params)}, func: (${func}) }`)

  // The legacy compiler emits functions that reference these three bindings.
  return `
    import bigInt from 'snarkjs/src/bigint.js'
    const __P__ = bigInt('21888242871839275222246405745257275088548364400416034343698204186575808495617')
    const __MASK__ = bigInt('28948022309329048855892746252171976963317496166410141009864396001978282409983')
    export const templates = { ${templateSources.join(',\n')} }
    export const functions = { ${functionSources.join(',\n')} }
  `
}

await mkdir(output, { recursive: true })
let circuitModule
for (const file of ['withdraw.json', 'withdraw_proving_key.bin', 'UPSTREAM-LICENSE']) {
  const source = join(artifacts, file)
  const content = await readFile(source).catch((error) => {
    if (error.code !== 'ENOENT') throw error
    throw new Error(`Missing ${file}. Extract the Confluxia v1 ceremony bundle into ${artifacts} or set CONFLUXIA_PROVER_DIR.`)
  })
  const hash = createHash('sha256').update(content).digest('hex')
  if (hash !== checksums.get(file)) throw new Error(`SHA-256 mismatch for ${file}`)
  if (file === 'withdraw.json') circuitModule = compileCircuit(content)
  await writeFile(join(output, file), content)
}

const circuitModuleId = 'confluxia:withdrawal-circuit'
const virtualCircuitId = `\0${circuitModuleId}`
const bundle = await rolldown({
  cwd: frontend,
  input: join(frontend, 'scripts/proof-worker.cjs'),
  platform: 'browser',
  plugins: [{
    name: 'confluxia-withdrawal-circuit',
    resolveId(id) {
      if (id === circuitModuleId) return virtualCircuitId
    },
    load(id) {
      if (id === virtualCircuitId) return circuitModule
    },
  }],
  transform: { define: { window: 'globalThis', 'navigator.hardwareConcurrency': '2' } },
  external: ['worker_threads', 'crypto'],
  resolve: { alias: { assert: 'assert/' } },
})
try {
  await bundle.write({ file: join(output, 'proof-worker.js'), format: 'iife', codeSplitting: false })
} finally {
  await bundle.close()
}
