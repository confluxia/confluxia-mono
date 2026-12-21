import { bytesToHex, hexToBytes, toHex, type Hex } from 'viem'
import { allPools, testnet, type Pool } from './contracts'
import { loadCircom } from './crypto-runtime'

const prefix = `confluxia-v1:${testnet.id}:`
const notePattern = /^confluxia-v1:(\d+):(0x[0-9a-f]{40}):(0x[0-9a-f]{124})$/i
let pedersen: ReturnType<typeof import('circomlibjs').buildPedersenHash> | undefined

export function createNote(pool: Pool) {
  const preimage = crypto.getRandomValues(new Uint8Array(62))
  return { pool, preimage, text: `${prefix}${pool.address}:${bytesToHex(preimage)}` }
}

export function parseNote(value: string) {
  const text = value.trim()
  const parts = notePattern.exec(text)
  if (!parts || Number(parts[1]) !== testnet.id) {
    throw new Error('Enter a Confluxia withdrawal note for Bittensor Testnet.')
  }
  const pool = allPools.find(({ address }) => address.toLowerCase() === parts[2].toLowerCase())
  if (!pool) throw new Error('This note belongs to a retired or unknown pool.')
  return { pool, preimage: hexToBytes(parts[3] as Hex) }
}

async function hashToField(bytes: Uint8Array) {
  pedersen ??= loadCircom().then(({ buildPedersenHash }) => buildPedersenHash()).catch((error) => {
    pedersen = undefined
    throw error
  })
  const hasher = await pedersen
  const { babyJub } = hasher
  const point = babyJub.unpackPoint(hasher.hash(bytes))
  if (!point) throw new Error('Could not compute the note commitment.')
  return toHex(babyJub.F.toObject(point[0]), { size: 32 })
}

export const hashCommitment = hashToField
export const hashNullifier = (preimage: Uint8Array) => hashToField(preimage.subarray(0, 31))

export function noteScalar(bytes: Uint8Array) {
  return BigInt(bytesToHex(bytes.slice().reverse())).toString()
}
