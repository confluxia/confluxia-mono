import { useQuery } from '@tanstack/react-query'
import { parseAbi, type Address } from 'viem'
import { usePublicClient } from 'wagmi'
import { testnet } from './contracts'
import { blake2b } from '@noble/hashes/blake2b'
import { concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils'

const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

function base58(bytes: Uint8Array) {
  let value = BigInt('0x' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(''))
  let text = ''
  for (; value > 0n; value /= 58n) text = alphabet[Number(value % 58n)] + text
  for (const byte of bytes) {
    if (byte !== 0) break
    text = '1' + text
  }
  return text
}

/** The Subtensor form of a 32-byte account, with the generic prefix 42 that Bittensor uses. */
export function ss58(publicKey: `0x${string}`) {
  const data = concatBytes(Uint8Array.of(42), hexToBytes(publicKey.slice(2)))
  const checksum = blake2b(concatBytes(utf8ToBytes('SS58PRE'), data), { dkLen: 64 }).slice(0, 2)
  return base58(concatBytes(data, checksum))
}

const mappingAbi = parseAbi(['function addressMapping(address) view returns (bytes32)'])

/** The Subtensor account of an EVM address, as the chain maps it. */
export function useSubtensorAddress(address?: Address) {
  const client = usePublicClient({ chainId: testnet.id })
  return useQuery({
    queryKey: ['subtensor-address', address], enabled: Boolean(client && address),
    queryFn: async () => ss58(await client!.readContract({
      address: '0x000000000000000000000000000000000000080c', abi: mappingAbi, functionName: 'addressMapping', args: [address!],
    })),
  })
}
