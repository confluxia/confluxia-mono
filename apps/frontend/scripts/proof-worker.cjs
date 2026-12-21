globalThis.Buffer = require('buffer/').Buffer
globalThis.process = require('process/browser')

const buildGroth16 = require('websnark/src/groth16')
const { genWitnessAndProve, toSolidityInput } = require('websnark/src/utils')
const compiledCircuit = require('confluxia:withdrawal-circuit')

async function fetchArtifact(name) {
  const response = await fetch(new URL(name, self.location.href))
  if (!response.ok) throw new Error(`Could not load the proving file ${name}.`)
  return response
}

self.onmessage = async ({ data: input }) => {
  let prover
  try {
    const [circuit, key] = await Promise.all([
      fetchArtifact('withdraw.json').then((response) => response.json()),
      fetchArtifact('withdraw_proving_key.bin').then((response) => response.arrayBuffer()),
    ])
    prover = await buildGroth16({ wasmInitialMemory: 1024 })
    const proof = toSolidityInput(await genWitnessAndProve(prover, input, { ...circuit, ...compiledCircuit }, key))
    self.postMessage({ proof: proof.proof })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Proof generation failed.' })
  } finally {
    prover?.terminate()
  }
}
