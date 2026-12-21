import { toFunctionSelector } from "viem";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { artifacts, network } from "hardhat";
import { encodeAbiParameters, encodeDeployData, getAddress, parseEther, toHex, zeroAddress, zeroHash, type Address, type Hex } from "viem";
import { deployManager } from "./helpers/deploy-manager.js";

const { viem, networkHelpers } = await network.create("default");
const publicClient = await viem.getPublicClient();
const denomination = parseEther("1");
const treeHeight = 20;
const rao = 1_000_000_000n;
const word = (value: bigint) => toHex(value, { size: 32 });
const firstCommitment = word(1n);
const firstNullifier = word(101n);
const secondNullifier = word(102n);

async function deployPool() {
  const hasher = await viem.deployContract("MockFieldHasher");
  const verifier = await viem.deployContract("MockInputVerifier");
  const [deployer, recipientWallet, relayerWallet] = await viem.getWalletClients();
  const feeManager = await deployManager(viem, [deployer.account.address, relayerWallet.account.address, 727, word(727n), zeroAddress]);
  const pool = await viem.deployContract("TAOConfluxia", [
    verifier.address, hasher.address, denomination, treeHeight, feeManager.address,
  ]);
  return {
    hasher,
    verifier,
    feeManager,
    pool,
    recipient: getAddress(recipientWallet.account.address),
    relayer: getAddress(relayerWallet.account.address),
  };
}

async function fundPool() {
  const setup = await deployPool();
  await setup.pool.write.deposit([firstCommitment], { value: denomination });
  const root = await setup.pool.read.getLastRoot();
  return { ...setup, root };
}

function withdrawalArgs(root: Hex, nullifier: Hex, recipient: Address, relayer: Address, fee = 0n, refund = 0n) {
  const proof = encodeAbiParameters([{ type: "uint256[6]" }], [[
    BigInt(root), BigInt(nullifier), BigInt(recipient), BigInt(relayer), fee, refund,
  ]]);
  return [proof, root, nullifier, recipient, relayer, fee, refund] as const;
}

describe("TAOConfluxia deposits", () => {
  test("stores the pool settings and rejects a zero denomination", async () => {
    const { pool, verifier, hasher, feeManager } = await networkHelpers.loadFixture(deployPool);
    assert.equal(await pool.read.denomination(), denomination);
    assert.equal(getAddress(await pool.read.verifier()), getAddress(verifier.address));
    assert.equal(getAddress(await pool.read.hasher()), getAddress(hasher.address));
    assert.equal(getAddress(await pool.read.feeManager()), getAddress(feeManager.address));
    assert.equal(getAddress(await pool.read.minerPool()), getAddress(feeManager.address));
    await assert.rejects(
      viem.deployContract("TAOConfluxia", [verifier.address, hasher.address, 0n, treeHeight, feeManager.address]),
      /denomination should be greater than 0/,
    );
  });

  test("requires the 20-level tree used by the bundled verifier", async () => {
    const { pool, hasher, feeManager } = await networkHelpers.loadFixture(deployPool);
    const verifier = await viem.deployContract("Verifier");
    const { bytecode } = await artifacts.readArtifact("TAOConfluxia");
    for (const height of [0, 1, 6, 19, 21, 31, 32, 2 ** 32 - 1]) {
      const data = encodeDeployData({
        abi: pool.abi,
        bytecode,
        args: [verifier.address, hasher.address, denomination, height, feeManager.address],
      });
      await viem.assertions.revertWithCustomErrorWithArgs(
        publicClient.call({ data }), pool, "InvalidMerkleTreeHeight", [height],
      );
    }
    const verifiedPool = await viem.deployContract("TAOConfluxia", [
      verifier.address, hasher.address, denomination, treeHeight, feeManager.address,
    ]);
    assert.equal(await verifiedPool.read.levels(), treeHeight);
  });

  test("rejects a verifier address without deployed code", async () => {
    const { pool, hasher, feeManager, recipient } = await networkHelpers.loadFixture(deployPool);
    const { bytecode } = await artifacts.readArtifact("TAOConfluxia");
    for (const invalidVerifier of [zeroAddress, recipient]) {
      const data = encodeDeployData({
        abi: pool.abi,
        bytecode,
        args: [invalidVerifier, hasher.address, denomination, treeHeight, feeManager.address],
      });
      await viem.assertions.revertWithCustomError(publicClient.call({ data }), pool, "InvalidVerifier");
    }
  });

  test("rejects a hasher address without deployed code", async () => {
    const { pool, verifier, feeManager, recipient } = await networkHelpers.loadFixture(deployPool);
    const { bytecode } = await artifacts.readArtifact("TAOConfluxia");
    for (const invalidHasher of [zeroAddress, recipient]) {
      const data = encodeDeployData({
        abi: pool.abi, bytecode, args: [verifier.address, invalidHasher, denomination, treeHeight, feeManager.address],
      });
      await viem.assertions.revertWithCustomError(publicClient.call({ data }), pool, "InvalidHasher");
    }
  });

  test("rejects a zero address, an EOA, and an unrelated contract as its shared fee manager", async () => {
    const { pool, verifier, hasher, recipient } = await networkHelpers.loadFixture(deployPool);
    const { bytecode } = await artifacts.readArtifact("TAOConfluxia");
    for (const invalidPool of [zeroAddress, recipient, verifier.address]) {
      const data = encodeDeployData({
        abi: pool.abi,
        bytecode,
        args: [verifier.address, hasher.address, denomination, treeHeight, invalidPool],
      });
      await viem.assertions.revertWithCustomError(publicClient.call({ data }), pool, "InvalidFeeManager");
    }
  });

  test("rejects a reverting or too-short fee notice even when the fee quote succeeds", async () => {
    const { pool, verifier, hasher } = await networkHelpers.loadFixture(deployPool);
    const { bytecode } = await artifacts.readArtifact("TAOConfluxia");
    for (const delay of [0n, 86_399n, 86_400n]) {
      const manager = await viem.deployContract("MockFeeNotice", [delay]);
      const data = encodeDeployData({
        abi: pool.abi, bytecode, args: [verifier.address, hasher.address, denomination, treeHeight, manager.address],
      });
      if (delay === 86_400n) await publicClient.call({ data });
      else await viem.assertions.revertWithCustomError(publicClient.call({ data }), pool, "InvalidFeeManager");
    }
  });

  test("records deposits, exact balance changes, and zero-based event indices", async () => {
    const { pool } = await networkHelpers.loadFixture(deployPool);
    const emptyRoot = await pool.read.getLastRoot();
    for (const [index, commitment] of [firstCommitment, word(2n)].entries()) {
      const hash = await pool.write.deposit([commitment], { value: denomination });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      const block = await publicClient.getBlock({ blockHash: receipt.blockHash });
      assert.equal(receipt.status, "success");
      await viem.assertions.emitWithArgs(hash, pool, "Deposit", [commitment, index, block.timestamp]);
      await viem.assertions.balancesHaveChanged(hash, [{ address: pool.address, amount: denomination }]);
      assert.equal(await pool.read.commitments([commitment]), true);
      assert.equal(await pool.read.nextIndex(), index + 1);
    }
    assert.notEqual(await pool.read.getLastRoot(), emptyRoot);
    assert.equal(await publicClient.getBalance({ address: pool.address }), 2n * denomination);
  });

  test("rolls back underpayment, overpayment, and zero-value deposits", async () => {
    const { pool } = await networkHelpers.loadFixture(deployPool);
    const emptyRoot = await pool.read.getLastRoot();
    for (const value of [0n, denomination - 1n, denomination + 1n]) {
      await viem.assertions.revertWith(
        pool.write.deposit([firstCommitment], { value, gas: 1_000_000n }),
        "Deposit must equal the pool denomination",
      );
      assert.equal(await pool.read.commitments([firstCommitment]), false);
      assert.equal(await pool.read.nextIndex(), 0);
      assert.equal(await pool.read.getLastRoot(), emptyRoot);
      assert.equal(await publicClient.getBalance({ address: pool.address }), 0n);
    }
    await pool.write.deposit([firstCommitment], { value: denomination });
    assert.equal(await pool.read.commitments([firstCommitment]), true);
  });

  test("rejects duplicate commitments, including a second zero commitment", async () => {
    const { pool } = await networkHelpers.loadFixture(deployPool);
    for (const commitment of [firstCommitment, zeroHash]) {
      await pool.write.deposit([commitment], { value: denomination });
      const root = await pool.read.getLastRoot();
      await viem.assertions.revertWith(
        pool.write.deposit([commitment], { value: denomination }), "The commitment has been submitted",
      );
      assert.equal(await pool.read.getLastRoot(), root);
    }
    assert.equal(await pool.read.nextIndex(), 2);
    assert.equal(await publicClient.getBalance({ address: pool.address }), 2n * denomination);
  });

  test("rejects an out-of-field commitment and refuses a deposit into a full tree", async () => {
    const { pool, hasher, verifier, feeManager } = await networkHelpers.loadFixture(deployPool);
    const invalid = word(await pool.read.FIELD_SIZE());
    await viem.assertions.revertWith(
      pool.write.deposit([invalid], { value: denomination }), "_left should be inside the field",
    );
    assert.equal(await pool.read.commitments([invalid]), false);

    const fullPool = await viem.deployContract(
      "FullTAOConfluxiaMock", [verifier.address, hasher.address, denomination, feeManager.address],
    );
    const fullRoot = await fullPool.read.getLastRoot();
    await viem.assertions.revertWith(
      fullPool.write.deposit([firstCommitment], { value: denomination }), "Merkle tree is full. No more leaves can be added",
    );
    assert.equal(await fullPool.read.commitments([firstCommitment]), false);
    assert.equal(await fullPool.read.nextIndex(), 2 ** treeHeight);
    assert.equal(await fullPool.read.getLastRoot(), fullRoot);
    assert.equal(await publicClient.getBalance({ address: fullPool.address }), 0n);
  });
});

describe("TAOConfluxia withdrawals", () => {
  test("pays a combined recipient and relayer exactly once in aggregate", async () => {
    const { pool, root, recipient } = await networkHelpers.loadFixture(fundPool);
    const hash = await pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, recipient, 7n * rao));
    await viem.assertions.balancesHaveChanged(hash, [
      { address: pool.address, amount: -denomination },
      { address: recipient, amount: denomination },
    ]);
  });

  test("rejects a zero recipient and a fee for a zero relayer without spending the note", async () => {
    const { pool, root, recipient } = await networkHelpers.loadFixture(fundPool);
    await viem.assertions.revertWithCustomError(
      pool.write.withdraw(withdrawalArgs(root, firstNullifier, zeroAddress, zeroAddress)), pool, "InvalidRecipient");
    await viem.assertions.revertWithCustomError(
      pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, zeroAddress, 1n)), pool, "InvalidRelayer");
    assert.equal(await pool.read.isSpent([firstNullifier]), false);
    await pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, zeroAddress));
    assert.equal(await pool.read.isSpent([firstNullifier]), true);
  });

  for (const fee of [0n, rao, denomination]) {
    test(`pays the recipient and relayer correctly with a fee of ${fee} wei`, async () => {
      const { pool, root, recipient, relayer } = await networkHelpers.loadFixture(fundPool);
      assert.equal(await pool.read.isSpent([firstNullifier]), false);
      const hash = await pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, relayer, fee));
      await viem.assertions.emitWithArgs(hash, pool, "Withdrawal", [recipient, firstNullifier, relayer, fee]);
      await viem.assertions.balancesHaveChanged(hash, [
        { address: pool.address, amount: -denomination },
        { address: recipient, amount: denomination - fee },
        { address: relayer, amount: fee },
      ]);
      assert.equal(await pool.read.isSpent([firstNullifier]), true);
      assert.equal(await pool.read.nullifierHashes([firstNullifier]), true);
    });
  }

  test("allows a retained older root and tracks spent nullifiers across repeated and empty queries", async () => {
    const { pool, root, recipient, relayer } = await networkHelpers.loadFixture(fundPool);
    await pool.write.deposit([word(2n)], { value: denomination });
    assert.notEqual(await pool.read.getLastRoot(), root);
    assert.deepEqual(await pool.read.isSpentArray([[]]), []);
    const args = withdrawalArgs(root, firstNullifier, recipient, relayer);
    await pool.write.withdraw(args);

    await viem.assertions.revertWith(pool.write.withdraw(args), "The note has been already spent");
    assert.deepEqual(
      await pool.read.isSpentArray([[firstNullifier, secondNullifier, firstNullifier, zeroHash]]),
      [true, false, true, false],
    );
    assert.equal(await publicClient.getBalance({ address: pool.address }), denomination);
  });

  test("rejects fees above the denomination, zero and unknown roots, and proofs bound to different inputs", async () => {
    const { pool, root, recipient, relayer } = await networkHelpers.loadFixture(fundPool);
    await viem.assertions.revertWith(
      pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, relayer, denomination + rao)),
      "Fee exceeds transfer value",
    );
    for (const invalidRoot of [zeroHash, word(303n)]) {
      assert.equal(await pool.read.isKnownRoot([invalidRoot]), false);
      await viem.assertions.revertWith(
        pool.write.withdraw(withdrawalArgs(invalidRoot, firstNullifier, recipient, relayer)),
        "Cannot find your merkle root",
      );
    }

    const [proof] = withdrawalArgs(root, firstNullifier, recipient, relayer);
    await viem.assertions.revertWith(
      pool.write.withdraw([proof, root, firstNullifier, relayer, recipient, 0n, 0n]), "Invalid withdraw proof",
    );
    assert.equal(await pool.read.isSpent([firstNullifier]), false);
    assert.equal(await publicClient.getBalance({ address: pool.address }), denomination);
  });

  test("rejects an expired root after the root history wraps", async () => {
    const { pool, root, recipient, relayer } = await networkHelpers.loadFixture(fundPool);
    const historySize = await pool.read.ROOT_HISTORY_SIZE();
    for (let i = 2; i <= historySize + 1; i++) {
      await pool.write.deposit([word(BigInt(i))], { value: denomination });
    }
    assert.equal(await pool.read.isKnownRoot([root]), false);
    await viem.assertions.revertWith(
      pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, relayer)), "Cannot find your merkle root",
    );
    assert.equal(await pool.read.isSpent([firstNullifier]), false);
  });

  test("preserves funds and the nullifier when the real verifier rejects or reverts", async () => {
    const { hasher, feeManager, recipient, relayer } = await networkHelpers.loadFixture(deployPool);
    const verifier = await viem.deployContract("Verifier");
    const pool = await viem.deployContract(
      "TAOConfluxia", [verifier.address, hasher.address, denomination, treeHeight, feeManager.address],
    );
    await pool.write.deposit([firstCommitment], { value: denomination });
    const root = await pool.read.getLastRoot();
    const [, ...inputs] = withdrawalArgs(root, firstNullifier, recipient, relayer);
    const zeroProof = encodeAbiParameters([{ type: "uint256[8]" }], [[0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]]);

    await viem.assertions.revertWith(pool.write.withdraw([zeroProof, ...inputs]), "Invalid withdraw proof");
    await viem.assertions.revertWithCustomErrorWithArgs(
      pool.write.withdraw(["0x", ...inputs]), verifier, "InvalidProofLength", [0n],
    );
    assert.equal(await pool.read.isSpent([firstNullifier]), false);
    assert.equal(await publicClient.getBalance({ address: pool.address }), denomination);
  });

  test("rejects attached value and a nonzero refund without spending the nullifier", async () => {
    const { pool, root, recipient, relayer } = await networkHelpers.loadFixture(fundPool);
    await viem.assertions.revertWith(
      pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, relayer), { value: 1n }),
      "Native withdrawals must not send value",
    );
    await viem.assertions.revertWith(
      pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, relayer, 0n, 1n)),
      "Native withdrawals do not support refunds",
    );
    assert.equal(await pool.read.isSpent([firstNullifier]), false);
    assert.equal(await publicClient.getBalance({ address: pool.address }), denomination);
  });

  test("rolls back if the recipient rejects a transfer or if the pool has no funds", async () => {
    const funded = await networkHelpers.loadFixture(fundPool);
    const rejectingRecipient = await viem.deployContract("BadRecipient");
    for (const fee of [0n, denomination]) {
      const args = withdrawalArgs(funded.root, firstNullifier, rejectingRecipient.address, funded.relayer, fee);
      await viem.assertions.revertWith(funded.pool.write.withdraw(args), "payment to _recipient did not go thru");
    }
    assert.equal(await funded.pool.read.isSpent([firstNullifier]), false);
    assert.equal(await publicClient.getBalance({ address: funded.pool.address }), denomination);

    const { pool, recipient, relayer } = await deployPool();
    const emptyRoot = await pool.read.getLastRoot();
    await viem.assertions.revertWith(
      pool.write.withdraw(withdrawalArgs(emptyRoot, firstNullifier, recipient, relayer)),
      "payment to _recipient did not go thru",
    );
    assert.equal(await pool.read.isSpent([firstNullifier]), false);
  });

  test("rolls back the recipient payment when the relayer rejects its fee and permits a retry", async () => {
    const { pool, root, recipient, relayer } = await networkHelpers.loadFixture(fundPool);
    const rejectingRelayer = await viem.deployContract("BadRecipient");
    const recipientBalance = await publicClient.getBalance({ address: recipient });
    const rejected = withdrawalArgs(root, firstNullifier, recipient, rejectingRelayer.address, rao);
    await viem.assertions.revertWith(
      pool.write.withdraw(rejected, { gas: 1_000_000n }),
      "payment to _relayer did not go thru",
    );
    assert.equal(await publicClient.getBalance({ address: recipient }), recipientBalance);
    assert.equal(await publicClient.getBalance({ address: pool.address }), denomination);
    assert.equal(await pool.read.isSpent([firstNullifier]), false);

    const retry = await pool.write.withdraw(withdrawalArgs(root, firstNullifier, recipient, relayer, rao));
    await viem.assertions.balancesHaveChanged(retry, [{ address: recipient, amount: denomination - rao }]);
    assert.equal(await pool.read.isSpent([firstNullifier]), true);
  });

  test("blocks a nested deposit from a withdrawal callback while completing the original withdrawal", async () => {
    const { pool, root, relayer } = await networkHelpers.loadFixture(fundPool);
    const nestedCommitment = word(2n);
    const callback = await viem.deployContract("ReentrantPoolRecipient", [pool.address, nestedCommitment]);
    const hash = await pool.write.withdraw(withdrawalArgs(root, firstNullifier, callback.address, relayer));
    await viem.assertions.balancesHaveChanged(hash, [{ address: callback.address, amount: denomination }]);
    assert.equal(await callback.read.reentryError(), toFunctionSelector("ReentrancyGuardReentrantCall()"));
    assert.equal(await pool.read.isSpent([firstNullifier]), true);
    assert.equal(await pool.read.commitments([nestedCommitment]), false);
    assert.equal(await pool.read.nextIndex(), 1);
    assert.equal(await pool.read.getLastRoot(), root);
  });

  test("limits the fee and still pays out when an upgraded fee manager misbehaves", async () => {
    const { verifier, hasher, recipient, relayer } = await networkHelpers.loadFixture(deployPool);
    const manager = await viem.deployContract("MockHostileManager");
    const pool = await viem.deployContract("TAOConfluxia", [verifier.address, hasher.address, denomination, treeHeight, manager.address]);
    const cap = denomination / 100n;
    // [quote mode, accrual mode, expected fee, skipped]. See MockHostileManager for the modes.
    const cases = [[0, 0, cap, false], [1, 0, 0n, false], [2, 0, 0n, false], [3, 0, 0n, false], [0, 1, 0n, true], [0, 2, 0n, true]] as const;
    for (const [index] of cases.entries()) await pool.write.deposit([word(BigInt(index + 1))], { value: denomination });
    const root = await pool.read.getLastRoot();
    for (const [index, [quoteMode, accrueMode, fee, skipped]] of cases.entries()) {
      await manager.write.configure([quoteMode, accrueMode]);
      const hash = await pool.write.withdraw(withdrawalArgs(root, word(BigInt(index + 101)), recipient, relayer, 5n * rao));
      await viem.assertions.balancesHaveChanged(hash, [
        { address: pool.address, amount: -denomination },
        { address: manager.address, amount: fee },
        { address: recipient, amount: denomination - fee - 5n * rao },
        { address: relayer, amount: 5n * rao },
      ]);
      if (skipped) await viem.assertions.emitWithArgs(Promise.resolve(hash), pool, "ProtocolFeeSkipped", [cap]);
    }
  });

  test("charges quotes up to 1% as they are and reduces higher ones to 1%", async () => {
    const { verifier, hasher, recipient, relayer } = await networkHelpers.loadFixture(deployPool);
    const manager = await viem.deployContract("MockHostileManager");
    const pool = await viem.deployContract("TAOConfluxia", [verifier.address, hasher.address, denomination, treeHeight, manager.address]);
    const cap = denomination / 100n;
    assert.equal(await pool.read.MAX_PROTOCOL_FEE_BPS(), 100n);
    const cases = [[cap - rao, cap - rao], [cap - 1n, cap - rao], [cap, cap], [cap + 1n, cap], [2n ** 256n - 1n, cap]] as const;
    for (const [index] of cases.entries()) await pool.write.deposit([word(BigInt(index + 1))], { value: denomination });
    const root = await pool.read.getLastRoot();
    for (const [index, [quote, fee]] of cases.entries()) {
      await manager.write.setQuote([quote]);
      const hash = await pool.write.withdraw(withdrawalArgs(root, word(BigInt(index + 101)), recipient, relayer));
      await viem.assertions.balancesHaveChanged(hash, [
        { address: manager.address, amount: fee },
        { address: recipient, amount: denomination - fee },
      ]);
    }
  });

  test("cannot skip the fee by limiting gas", async () => {
    const { pool, feeManager, root, recipient, relayer } = await networkHelpers.loadFixture(fundPool);
    await feeManager.write.scheduleWithdrawalFeeUpdate([10]);
    await networkHelpers.time.increase(86_400);
    await feeManager.write.executeWithdrawalFeeUpdate();
    const args = withdrawalArgs(root, firstNullifier, recipient, relayer);
    const fee = denomination / 1_000n;
    let succeeded = 0;
    for (let gas = 60_000n; gas <= 400_000n; gas += 2_000n) {
      const snapshot = await networkHelpers.takeSnapshot();
      const hash = await pool.write.withdraw(args, { gas }).catch(() => undefined);
      if (hash && (await publicClient.getTransactionReceipt({ hash })).status === "success") {
        succeeded++;
        assert.equal(await feeManager.read.accruedProtocolFees(), fee, `gas ${gas}`);
      }
      await snapshot.restore();
    }
    assert.ok(succeeded > 10);
  });
});
