import { isHex, size, toHex, zeroAddress, type Address, type Hex } from 'viem'
import { apiGet, findPool, readPools } from './api'
import type { Pool } from './contracts'
import { hashCommitment, hashNullifier, noteScalar } from './notes'
import { loadCircom } from './crypto-runtime'

type Leaf = { commitment: Hex; leafIndex: number }

async function readDepositLeaves(pool: Pool, count: number): Promise<Leaf[]> {
  // Commitments are append-only and public. Fetch the whole prefix so that the request
  // does not identify the user's leaf.
  const leaves: Leaf[] = []
  while (leaves.length < count) {
    const start = leaves.length
    const limit = Math.min(2048, count - start)
    const batch = await apiGet<Leaf[]>(`pools/${pool.address}/deposits?start=${start}&limit=${limit}`)
    if (batch.length !== limit || batch.some((leaf, i) =>
      leaf.leafIndex !== start + i || !isHex(leaf.commitment) || size(leaf.commitment) !== 32)) {
      throw new Error('Deposit history is incomplete. Please retry shortly.')
    }
    leaves.push(...batch)
  }
  return leaves
}

async function buildPath(leaves: bigint[], index: number, zero: bigint, levels: number) {
  const { buildMimcSponge } = await loadCircom()
  const mimc = await buildMimcSponge()
  const hash = (left: bigint, right: bigint) => mimc.F.toObject(mimc.multiHash([left, right]))
  const pathElements: string[] = []
  const pathIndices: number[] = []

  for (let level = 0; level < levels; level++) {
    pathElements.push((leaves[index ^ 1] ?? zero).toString())
    pathIndices.push(index % 2)
    const parents: bigint[] = []
    for (let i = 0; i < leaves.length; i += 2) parents.push(hash(leaves[i], leaves[i + 1] ?? zero))
    leaves = parents
    index = Math.floor(index / 2)
    zero = hash(zero, zero)
  }

  return { root: toHex(leaves[0], { size: 32 }), pathElements, pathIndices }
}

type Witness = {
  root: string
  nullifierHash: string
  recipient: string
  relayer: string
  fee: string
  refund: string
  nullifier: string
  secret: string
  pathElements: string[]
  pathIndices: number[]
}

function prove(witness: Witness) {
  const url = new URL(`${import.meta.env.BASE_URL}prover/proof-worker.js`, document.baseURI)
  return new Promise<Hex>((resolve, reject) => {
    const worker = new Worker(url)
    const timeout = window.setTimeout(() => finish(undefined, 'Proof generation timed out. Please try again.'), 180_000)

    function finish(proof?: unknown, error?: string) {
      window.clearTimeout(timeout)
      worker.terminate()
      if (typeof proof === 'string' && isHex(proof) && size(proof) === 256) resolve(proof)
      else reject(new Error(error || 'The prover returned an invalid result.'))
    }

    worker.onmessage = ({ data }) => finish(data.proof, data.error)
    worker.onerror = () => finish(undefined, 'The browser could not run the withdrawal prover.')
    worker.postMessage(witness)
  })
}

export async function prepareWithdrawal(
  pool: Pool, preimage: Uint8Array, recipient: Address, progress: (label: string) => void,
  relayer: Address = zeroAddress, fee = 0n,
) {
  progress('Reading pool deposits…')
  const [commitment, nullifierHash, state] = await Promise.all([
    hashCommitment(preimage), hashNullifier(preimage), readPools(),
  ])
  const details = findPool(state, pool)
  if (!details) throw new Error('This pool is not available.')
  const { deposits: count, levels, zero, root: expectedRoot } = details
  if (count === 0) throw new Error('This pool has no finalized deposits yet. New deposits take about a minute to finalize.')
  if (levels !== 20) throw new Error('The pool tree does not match the withdrawal circuit.')
  const logs = await readDepositLeaves(pool, count)
  const index = logs.findIndex((leaf) => leaf.commitment.toLowerCase() === commitment)
  if (index < 0) throw new Error('No finalized deposit was found for this note. New deposits take about a minute to finalize.')
  const { root, pathElements, pathIndices } = await buildPath(logs.map((leaf) => BigInt(leaf.commitment)), index, zero, levels)
  if (root !== expectedRoot.toLowerCase()) throw new Error('The reconstructed Merkle root does not match the pool.')

  progress('Generating proof locally…')
  const proof = await prove({
    root: BigInt(root).toString(),
    nullifierHash: BigInt(nullifierHash).toString(),
    recipient: BigInt(recipient).toString(),
    relayer: BigInt(relayer).toString(),
    fee: fee.toString(),
    refund: '0',
    nullifier: noteScalar(preimage.subarray(0, 31)),
    secret: noteScalar(preimage.subarray(31)),
    pathElements,
    pathIndices,
  })

  return [proof, root, nullifierHash, recipient, relayer, fee, 0n] as const
}
