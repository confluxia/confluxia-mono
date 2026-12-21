import type { Address } from 'viem'

export const testnetDeployment = {
  chainId: 945,
  rpcUrl: 'https://test.chain.opentensor.ai',
  pools: [
    // Retired: no new deposits. Notes in it can still be withdrawn.
    { amount: '0.1', address: '0xA633249B25c1900f6bbD8A3226De97D5E87C3f9C', retired: true },
    { amount: '1', address: '0xD1B87D78700aD562921FfE11b84C4c24539AebBD' },
    { amount: '10', address: '0xC555D965eE0eE6e7A2cf09aCF070a0C9a7F74bbD' },
    { amount: '100', address: '0xbC16C380Eba8C054F37e12A37D039E6c6A1f41F1' },
    { amount: '1000', address: '0x59F9E2C91FDB976d2019ec727E686a78B6fa2Be2' },
  ],
  protocol: {
    feeManager: '0x65EdaFF20C2d253Ff229B0d10efeD72d0b7EB1FC',
    /** Owns upgrades of the fee manager, which is a proxy. */
    timelock: '0x9A415a15a2c9DB86B038b63EbA26a2E07d4Dd372',
    hasher: '0x25363b90bd7544f58910C8A3C889D6889A233Db0',
    verifier: '0xD29498356B506CdBDa1f32212B68FD586b186058',
  },
} as const satisfies {
  chainId: number
  rpcUrl: string
  pools: readonly { amount: string; address: Address; retired?: true }[]
  protocol: Record<'feeManager' | 'timelock' | 'hasher' | 'verifier', Address>
}
