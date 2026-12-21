import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { network } from "hardhat";
import { concatHex, encodeAbiParameters, maxUint256, slice, size } from "viem";

import confluxiaVerifierModule from "../ignition/modules/ConfluxiaVerifier.js";
import { proofWords, publicInputs, type ProofWords, type PublicInputs } from "../scripts/known-proof.js";

const { ignition, viem, networkHelpers } = await network.create("default");
const baseField = 21888242871839275222246405745257275088696311157297823662689037894645226208583n;
const scalarField = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

// Proof and public inputs from the previous verification key.
const legacyProofWords: ProofWords = [
  0x1885152d2b546443decf70c81da6b2131df5576b4070348a1587551ddad4ec9fn,
  0x1ce651e5686bee824dfb6c4dc558da63a4573ac7683afe20340ab1d19a159441n,
  0x2d12ae87b1f403c1b9017f01ea330124977d3416ae865803fab7e75812bb54e4n,
  0x018901c22ed75440f03f3515b0ae2d706649c9b4936855455e72d04b8942f634n,
  0x304b85c78e401ba946f233558642ab0cc5a0e6e3fe2cf50dfffaad824e2c393an,
  0x00d82c914bb940000782aed1ef2465a4ee1c2d126166c10888bae694e4a867bdn,
  0x2f617d7e59dae5914ab864af054bd57f83295a1740e5f47a9a66be170a4a977dn,
  0x10216abbb17c8f7b50ca7e535bef3792c15b3fdef12175eb55c24f3f210f0119n,
];
const legacyPublicInputs: PublicInputs = [
  0x08d0e6fc54c9b698c3a057d7cf27a72d1d64ed5c767fb6c390602f48a995079an,
  0x0c2f882c8132683bffea92c8cf094cd11702f6915898d847132a8c8825980081n,
  0x7b6079e2c7235f8a55370348af121d73b4cc959bn,
  0x58f970044273705ab3b0e87828e71123a7f95c9dn,
  0x43a9539bbf5000n,
  0n,
];
const zeroInputs: PublicInputs = [0n, 0n, 0n, 0n, 0n, 0n];

function encodeProof(words: ProofWords) {
  return encodeAbiParameters([{ type: "uint256[8]" }], [words]);
}

const validProof = encodeProof(proofWords);
const zeroProof = encodeProof([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]);

async function deployVerifier() {
  return ignition.deploy(confluxiaVerifierModule);
}

describe("Confluxia verifier", () => {
  test("accepts a Confluxia v1 Groth16 proof and its exact public inputs", async () => {
    // This also covers the fallback: Hardhat has addition at 0x06, while Bittensor has it at 0x09.
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    assert.equal(await verifier.read.verifyProof([validProof, publicInputs]), true);
  });

  test("rejects a proof generated with the previous proving key", async () => {
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    assert.equal(await verifier.read.verifyProof([encodeProof(legacyProofWords), legacyPublicInputs]), false);
  });

  test("rejects a valid proof when any of its six public inputs is modified", async () => {
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    const fields = ["root", "nullifier", "recipient", "relayer", "fee", "refund"];
    for (const [index, field] of fields.entries()) {
      const changedInputs: PublicInputs = [...publicInputs];
      changedInputs[index] += 1n;
      assert.equal(await verifier.read.verifyProof([validProof, changedInputs]), false, field);
    }
  });

  test("rejects the all-zero proof and processes the highest in-field scalar", async () => {
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    assert.equal(await verifier.read.verifyProof([zeroProof, zeroInputs]), false);
    assert.equal(await verifier.read.verifyProof([zeroProof, [scalarField - 1n, 0n, 0n, 0n, 0n, 0n]]), false);
  });

  test("rejects any encoding other than a 256-byte proof", async () => {
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    for (const proof of ["0x", slice(validProof, 0, 255), concatHex([validProof, "0x00"])] as const) {
      await viem.assertions.revertWithCustomErrorWithArgs(
        verifier.read.verifyProof([proof, publicInputs]), verifier, "InvalidProofLength", [BigInt(size(proof))],
      );
    }
  });

  test("rejects a point outside the curve", async () => {
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    const invalidPoint = encodeProof([1n, 1n, 0n, 0n, 0n, 0n, 0n, 0n]);
    await viem.assertions.revert(verifier.read.verifyProof([invalidPoint, zeroInputs]));
  });

  test("checks the base field bound for every proof coordinate", async () => {
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    for (const index of proofWords.keys()) {
      const invalidWords: ProofWords = [...proofWords];
      invalidWords[index] = baseField;
      await viem.assertions.revertWith(
        verifier.read.verifyProof([encodeProof(invalidWords), publicInputs]),
        "verifier-proof-element-gte-prime-q",
      );
    }
  });

  test("checks the scalar field bound for every public input, including uint256.max", async () => {
    const { verifier } = await networkHelpers.loadFixture(deployVerifier);
    for (const index of publicInputs.keys()) {
      const invalidInputs: PublicInputs = [...publicInputs];
      invalidInputs[index] = index === publicInputs.length - 1 ? maxUint256 : scalarField;
      await viem.assertions.revertWith(
        verifier.read.verifyProof([validProof, invalidInputs]), "verifier-gte-snark-scalar-field",
      );
    }
  });
});
