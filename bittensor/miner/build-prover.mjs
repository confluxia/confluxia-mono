// Run with the same locked dependency tree and patched snarkjs as the frontend.
import { createRequire } from 'node:module'
import { readFileSync, copyFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
const front = resolve(process.argv[2] || '../../apps/frontend')
const out = resolve('confluxia_cli')
const require = createRequire(front + '/package.json')
const { rolldown } = await import(require.resolve('rolldown'))
const files = front + '/prover/confluxia-groth16-v1/'
for (const line of readFileSync(front+'/prover/SHA256SUMS','utf8').trim().split('\n')) {
  const [hash,file] = line.split(/\s+/)
  if (createHash('sha256').update(readFileSync(files+file)).digest('hex') !== hash) throw Error(file)
  copyFileSync(files+file,out+'/'+file)
}
const { templates, functions } = JSON.parse(readFileSync(files+'withdraw.json'))
const circuit = `
  const bigInt=require('snarkjs/src/bigint.js')
  const __P__=bigInt('21888242871839275222246405745257275088548364400416034343698204186575808495617')
  const __MASK__=bigInt('28948022309329048855892746252171976963317496166410141009864396001978282409983')
  exports.templates={${Object.entries(templates).map(([k,v])=>JSON.stringify(k)+':('+v+')')}}
  exports.functions={${Object.entries(functions).map(([k,v])=>JSON.stringify(k)+':{params:'+JSON.stringify(v.params)+',func:('+v.func+')}')}}
`
const entry = readFileSync('prover.cjs','utf8')
const bundle = await rolldown({cwd: front, platform:'node', input:front+'/miner.cjs',
  transform:{define:{'navigator.hardwareConcurrency':'2'}},
  plugins:[{name:'miner',resolveId(id){
    if(id===front+'/miner.cjs') return id
    if(id==='confluxia:withdrawal-circuit') return front+'/circuit.cjs'
  },load(id){
    if(id===front+'/miner.cjs') return entry
    if(id===front+'/circuit.cjs') return circuit
  }}]})
await bundle.write({file:out+'/proof.cjs',format:'cjs',codeSplitting:false})
await bundle.close()
