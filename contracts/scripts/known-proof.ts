export type ProofWords = [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
export type PublicInputs = [bigint, bigint, bigint, bigint, bigint, bigint];

// Confluxia v1 proof for a 20-level tree seeded with the pool's ZERO_VALUE.
// The note uses the public test witness nullifier=1, secret=2 at leaf index 0.
export const proofWords: ProofWords = [
  0x0c6c2784452d63055fbfa1170e5f315347f83e3ff18debc0b74737a21bd87412n,
  0x0520ea9b7db9b34de36410bd521e46df5c6d0eaf784e9ecc473f4323f188b5d3n,
  0x130f20613c675235bd6ba99384974a6c324418a3fcc25e57aa0a528adc521f17n,
  0x1f8612d1e3c8155bc53cc0c79ece97ab4423633f46711027be87099a2e387b82n,
  0x1f0bbe8936ea5d3655f0bc43f227b3a9a8f115916e7d6918205689cfa8d5dd70n,
  0x07d2fd5e42a47a670a8912d626eebf066aae320e537f69339cba25bcd107ca99n,
  0x0e92a1a3de9d006c1c993139121f7720407b1f142b0bc6d9e7d465c2e27033cdn,
  0x0480540cc1632a12cdd62f98f81e0265c3fbad6e2afba8bdbb7838112542d011n,
];
export const publicInputs: PublicInputs = [
  11473353956606324411313882533915818929789291725179009753548999087219810411692n,
  15188759486016725868344403663296721188374024430739473840722227864599086804552n,
  0x70997970c51812dc3a010c7d01b50e0d17dc79c8n,
  0x3c44cdddb6a900fa2b585dd299e03d12fa4293bcn,
  1_000_000_000n,
  0n,
];

// Pedersen hash of the same public witness. Never deposit real funds with it.
export const commitment = "0x25a6bdfb2826d2cebc3db87f0af822d09845a98a4ea3cf15b69ae6eaf0f495cc";
