// Local process only. No secret material in command arguments or output.
const { buildPedersenHash, buildMimcSponge } = require('circomlibjs')
const buildGroth16 = require('websnark/src/groth16')
const { genWitnessAndProve, toSolidityInput } = require('websnark/src/utils')
const circuitCode = require('confluxia:withdrawal-circuit')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

function artifact(name, digest) {
  const data = fs.readFileSync(path.join(__dirname, name))
  if (createHash('sha256').update(data).digest('hex') !== digest) throw Error('Artifact checksum mismatch')
  return data
}

async function main({ secret, leaves, root, zero, recipient }) {
  const bytes = Buffer.from(secret, 'hex')
  if (bytes.length !== 62) throw Error('Invalid note')
  const ped = await buildPedersenHash()
  const field = b => ped.babyJub.F.toObject(ped.babyJub.unpackPoint(ped.hash(b))[0])
  const commitment = field(bytes)
  const nullifierHash = field(bytes.subarray(0, 31))
  const result = { commitment: commitment.toString(), nullifierHash: nullifierHash.toString() }
  if (!leaves) return result
  let nodes = leaves.map(BigInt)
  let index = nodes.indexOf(commitment)
  if (index < 0) return { error: 'Note is absent from finalized deposits. Check the pool and finalization.' }
  const mimc = await buildMimcSponge()
  const hash = (a,b) => mimc.F.toObject(mimc.multiHash([a,b]))
  const pathElements = [], pathIndices = []
  let empty = BigInt(zero)
  for (let depth = 0; depth < 20; depth++) {
    pathElements.push((nodes[index ^ 1] ?? empty).toString())
    pathIndices.push(index % 2)
    const parents = []
    for (let i=0; i<nodes.length; i+=2) parents.push(hash(nodes[i], nodes[i+1] ?? empty))
    nodes = parents
    index = Math.floor(index / 2)
    empty = hash(empty,empty)
  }
  if (nodes[0] !== BigInt(root)) return { error: 'Deposit tree differs from the on-chain root.' }
  const scalar = b => BigInt('0x' + Buffer.from(b).reverse().toString('hex')).toString()
  const witness = { root: nodes[0].toString(), nullifierHash: result.nullifierHash,
    recipient: BigInt(recipient).toString(), relayer: '0', fee: '0', refund: '0',
    nullifier: scalar(bytes.subarray(0,31)), secret: scalar(bytes.subarray(31)), pathElements, pathIndices }
  const circuit = JSON.parse(artifact('withdraw.json','3ddd61dbff09caeec82d8edde95c674a3c34f9e66b1fe9f2c8783e72fe536f98'))
  const key = artifact('withdraw_proving_key.bin','6b896c328c4a49468437efcf2aedc6473d7638ac05d0be89d93dd90e1ae703cb')
  const prover = await buildGroth16({ wasmInitialMemory: 1024 })
  try {
    const data = key.buffer.slice(key.byteOffset,key.byteOffset+key.length)
    result.proof = toSolidityInput(await genWitnessAndProve(prover,witness,{...circuit,...circuitCode},data)).proof
    return result
  } finally { prover.terminate() }
}

main(JSON.parse(fs.readFileSync(0,'utf8'))).then(r => process.stdout.write(JSON.stringify(r)))
  .catch(() => { process.stderr.write('Local proof generation failed.\n'); process.exit(1) })
