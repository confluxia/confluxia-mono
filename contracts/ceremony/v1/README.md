# Confluxia v1 Groth16 setup

The Confluxia v1 key uses the `Withdraw(20)` circuit with six public inputs in the order root, nullifier hash, recipient, relayer, fee, and refund. A Phase 2 contribution to the published v2.1 ceremony rotated the Groth16 delta point and matching proving key queries.

The contribution hash is `0xe4d526c12f1d7f5f939738a26341225d5e68f9bb5c4d7b2c9f445e87856912d7a57e99b0ecd07c08593e72e07e902a88b9eb867b3dd449cab09f12f8e12a4027` at position **1115**. The setup relies on the published Phase 1 artifact and assumes at least one honest participant in each phase erased their secret randomness.

## Prover files

The local release bundle is `artifacts/confluxia-groth16-v1.zip`. The bundle contains the public files below. Publish the bundle with the matching verifier release. The repository tracks the [SHA-256 manifest](SHA256SUMS), and the bundle lives outside Git.

| File | Purpose |
| --- | --- |
| `withdraw.json` | Compiled 20-level withdrawal circuit for the witness calculator |
| `withdraw_proving_key.bin` | Confluxia v1 proving key in the websnark format |
| `withdraw_verification_key.json` | Matching verification key for off-chain checks |
| `confluxia-v1.params` | Updated public Phase 2 transcript and parameters |
| `transcript.txt` | Constraint-system hash and all 1,115 contribution hashes |

Use the [pinned websnark prover](https://github.com/tornadocash/websnark/tree/4c0af6a8b65aabea3c09f377f63c44e7a58afa6d) with the bundle's circuit and proving key. Build paths to the target pool's root using its `ZERO_VALUE()` and 20 levels. Proofs from the legacy key fail against the v1 verifier. For a pool deployed with the legacy key, continue using its matching legacy artifacts.

## Verify the setup

1. Check the extracted files against `SHA256SUMS` using `sha256sum -c SHA256SUMS`.
2. Fetch `tornado.params` from the [v2.1 release](https://github.com/tornadocash/tornado-core/releases/tag/v2.1) and `phase1radix2m15` from the [pinned ceremony server](https://github.com/tornadocash/trusted-setup-server/tree/525c237b6c83ad4e9f6d0008de2c7baca7b0be76/server/snark_files). Their SHA-256 hashes are `a5ffc0f15f046692fea7f9a1bb9e29f34a08ce37324590c74e2e609949fe3a44` and `0f737b088c3910bbb8477daaae6192ba51e3ebe04c6a830f1ad32fc795ecd715`, respectively.
3. Build `verify_contribution` and `generate_verifier` from the [pinned phase2-bn254 commit](https://github.com/tornadocash/phase2-bn254/tree/397e170b4103045b417410afdb57e07d336cc65a). Run the following commands from the directory containing both transcripts, the circuit, and `phase1radix2m15`.

   ```sh
   verify_contribution withdraw.json tornado.params confluxia-v1.params
   generate_verifier confluxia-v1.params GeneratedVerifier.sol
   ```

4. Compare the coordinates in `GeneratedVerifier.sol` with `verifyingKey()` in `contracts/confluxia/Verifier.sol`.

5. To reproduce the client keys, save the v2.1 release's `withdraw_proving_key.json` as `base-proving-key.json`. Use `export_keys` and `copy_json` from the same phase2-bn254 commit and run `buildpkey.js` from the pinned websnark checkout.

   ```sh
   export_keys confluxia-v1.params rebuilt-vk.json rebuilt-queries.json
   copy_json base-proving-key.json rebuilt-queries.json rebuilt-pk.json
   node /path/to/websnark/tools/buildpkey.js -i rebuilt-pk.json -o rebuilt-pk.bin
   cmp rebuilt-vk.json withdraw_verification_key.json
   cmp rebuilt-pk.bin withdraw_proving_key.bin
   ```

The reconstructed initial parameters matched the published parameters byte for byte. Verification checked all 1,115 Phase 2 contributions against the published Phase 1 artifact, and the Circom 0.0.35 build matched the published constraints and public signal counts. A fresh proof passed a local deposit and withdrawal and read-only calls on both Bittensor networks. The Hardhat suite checks the new proof, public input binding, and rejection of a legacy proof.
