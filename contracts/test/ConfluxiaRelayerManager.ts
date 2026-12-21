import { toFunctionSelector } from "viem";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { artifacts, network } from "hardhat";
import {
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  maxUint256,
  parseEther,
  parseAbi,
  parseEventLogs,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import { deployManager, encodeManagerDeployment } from "./helpers/deploy-manager.js";

const { viem, networkHelpers } = await network.create("default");
const publicClient = await viem.getPublicClient();
const denomination = parseEther("1");
const treeHeight = 20;
const maxFee = denomination / 1_000n;
const relayerFee = parseEther("0.01");
const rao = 1_000_000_000n;
const word = (value: bigint) => toHex(value, { size: 32 });

async function deployPools() {
  const hasher = await viem.deployContract("MockFieldHasher");
  const verifier = await viem.deployContract("MockInputVerifier");
  const [deployer, admin, recipient, relayer, treasury] = await viem.getWalletClients();
  const feeManager = await deployManager(viem, [admin.account.address, treasury.account.address, 727, word(727n), zeroAddress]);
  const taoArgs = [verifier.address, hasher.address, denomination, treeHeight, feeManager.address] as const;
  const taoPool = await viem.deployContract("TAOConfluxia", taoArgs);
  return { feeManager, taoPool, taoArgs, deployer, admin, recipient, relayer, treasury };
}

function withdrawalArgs(root: Hex, nullifier: Hex, recipient: Address, relayer: Address, fee = relayerFee) {
  const proof = encodeAbiParameters([{ type: "uint256[6]" }], [[
    BigInt(root), BigInt(nullifier), BigInt(recipient), BigInt(relayer), fee, 0n,
  ]]);
  return [proof, root, nullifier, recipient, relayer, fee, 0n] as const;
}

async function applyFee(
  feeManager: Awaited<ReturnType<typeof deployPools>>["feeManager"],
  feeBps: number,
  admin: Address,
  helpers = networkHelpers,
) {
  await feeManager.write.scheduleWithdrawalFeeUpdate([feeBps], { account: admin });
  const [, executeAfter] = await feeManager.read.pendingWithdrawalFeeUpdate();
  await helpers.time.increaseTo(executeAfter);
  await feeManager.write.executeWithdrawalFeeUpdate();
}

describe("ConfluxiaRelayerManager", () => {
  test("rejects legacy miner-link calls and omits the link event from its ABI", async () => {
    const { feeManager, recipient } = await networkHelpers.loadFixture(deployPools);
    const userAddress = getAddress(recipient.account.address);
    const legacyAbi = parseAbi([
      "function setMiner(bytes32 miner)",
      "function minerOf(address user) view returns (bytes32)",
    ]);
    const formerCalls = [
      encodeFunctionData({ abi: legacyAbi, functionName: "setMiner", args: [word(1n)] }),
      encodeFunctionData({ abi: legacyAbi, functionName: "minerOf", args: [userAddress] }),
    ];
    for (const data of formerCalls) {
      await viem.assertions.revert(publicClient.call({ account: userAddress, to: feeManager.address, data }));
    }
    const removedNames = new Set(["setMiner", "minerOf", "MinerSelected"]);
    assert.ok(feeManager.abi.every((entry) => !("name" in entry && removedNames.has(entry.name))));
  });

  test("lets only the admin schedule and anyone execute after one day", async () => {
    const { feeManager, deployer, admin, recipient, treasury } = await networkHelpers.loadFixture(deployPools);
    assert.ok(await feeManager.read.hasRole([zeroHash, admin.account.address]));
    assert.equal(getAddress(await feeManager.read.feeTreasury()), getAddress(treasury.account.address));
    assert.equal(await feeManager.read.withdrawalFeeBps(), 0);
    assert.equal(await feeManager.read.protocolFee([denomination]), 0n);
    assert.equal(await feeManager.read.MAX_WITHDRAWAL_FEE_BPS(), 10);
    const delay = await feeManager.read.WITHDRAWAL_FEE_DELAY();
    assert.equal(delay, 86_400n);
    assert.deepEqual(await feeManager.read.pendingWithdrawalFeeUpdate(), [0, 0n]);
    await viem.assertions.revert(publicClient.call({
      account: admin.account,
      to: feeManager.address,
      data: encodeFunctionData({ abi: parseAbi(["function setWithdrawalFeeBps(uint16)"]), args: [10] }),
    }));

    for (const { account } of [deployer, recipient, treasury]) {
      await viem.assertions.revertWithCustomError(
        feeManager.write.scheduleWithdrawalFeeUpdate([10], { account }), feeManager, "AccessControlUnauthorizedAccount",
      );
    }
    await viem.assertions.revertWithCustomErrorWithArgs(
      feeManager.write.scheduleWithdrawalFeeUpdate([11], { account: admin.account }), feeManager, "FeeAboveMaximum", [11],
    );
    await viem.assertions.revertWithCustomError(
      feeManager.write.scheduleWithdrawalFeeUpdate([0], { account: admin.account }), feeManager, "FeeUnchanged",
    );
    await viem.assertions.revertWithCustomError(
      feeManager.write.executeWithdrawalFeeUpdate(), feeManager, "NoScheduledFeeUpdate",
    );
    const scheduled = await feeManager.write.scheduleWithdrawalFeeUpdate([10], { account: admin.account });
    const { blockHash } = await publicClient.waitForTransactionReceipt({ hash: scheduled });
    const { timestamp } = await publicClient.getBlock({ blockHash });
    const executeAfter = timestamp + delay;
    await viem.assertions.emitWithArgs(scheduled, feeManager, "WithdrawalFeeUpdateScheduled", [10, executeAfter]);
    assert.deepEqual(await feeManager.read.pendingWithdrawalFeeUpdate(), [10, executeAfter]);

    await networkHelpers.time.increaseTo(executeAfter - 1n);
    await viem.assertions.revertWithCustomErrorWithArgs(
      publicClient.simulateContract({ ...feeManager, functionName: "executeWithdrawalFeeUpdate" }),
      feeManager, "FeeUpdateNotReady", [executeAfter],
    );
    assert.equal(await feeManager.read.protocolFee([denomination]), 0n);
    await networkHelpers.time.setNextBlockTimestamp(executeAfter);
    await viem.assertions.emitWithArgs(
      feeManager.write.executeWithdrawalFeeUpdate({ account: recipient.account }),
      feeManager, "WithdrawalFeeUpdated", [0, 10],
    );
    assert.deepEqual(await feeManager.read.pendingWithdrawalFeeUpdate(), [0, 0n]);
    await viem.assertions.revertWithCustomError(
      feeManager.write.executeWithdrawalFeeUpdate(), feeManager, "NoScheduledFeeUpdate",
    );
    assert.equal(await feeManager.read.protocolFee([denomination]), maxFee);
    await applyFee(feeManager, 0, admin.account.address);
    assert.equal(await feeManager.read.protocolFee([denomination]), 0n);
  });

  test("expires an unapplied fee change and requires a fresh notice period", async () => {
    const { feeManager, admin } = await networkHelpers.loadFixture(deployPools);
    await feeManager.write.scheduleWithdrawalFeeUpdate([10], { account: admin.account });
    const [, executeAfter] = await feeManager.read.pendingWithdrawalFeeUpdate();
    const expiry = executeAfter + await feeManager.read.EXECUTION_WINDOW();
    await networkHelpers.time.setNextBlockTimestamp(expiry);
    await viem.assertions.revertWithCustomErrorWithArgs(
      feeManager.write.executeWithdrawalFeeUpdate(), feeManager, "FeeUpdateExpired", [expiry]);
    await feeManager.write.cancelWithdrawalFeeUpdate({ account: admin.account });
    await feeManager.write.scheduleWithdrawalFeeUpdate([10], { account: admin.account });
    const [, next] = await feeManager.read.pendingWithdrawalFeeUpdate();
    await networkHelpers.time.setNextBlockTimestamp(next + await feeManager.read.EXECUTION_WINDOW() - 1n);
    await feeManager.write.executeWithdrawalFeeUpdate();
    assert.equal(await feeManager.read.withdrawalFeeBps(), 10);
  });

  test("lets an admin sweep untracked funds without touching accrued fees", async () => {
    const { feeManager, admin, treasury, recipient } = await networkHelpers.loadFixture(deployPools);
    await feeManager.write.accrueProtocolFee({ value: 5n * rao });
    await viem.assertions.revertWithCustomError(
      feeManager.write.sweepSurplus({ account: admin.account }), feeManager, "NoSurplus");
    await networkHelpers.setBalance(feeManager.address, 12n * rao);
    await viem.assertions.revertWithCustomError(
      feeManager.write.sweepSurplus({ account: recipient.account }), feeManager, "AccessControlUnauthorizedAccount");
    const sweep = await feeManager.write.sweepSurplus({ account: admin.account });
    await viem.assertions.balancesHaveChanged(sweep, [{ address: treasury.account.address, amount: 7n * rao }]);
    await feeManager.write.claimProtocolFees();
    assert.equal(await publicClient.getBalance({ address: feeManager.address }), 0n);
  });

  test("reports no surplus and still pays all fees when the chain hides the existential deposit", async () => {
    const { feeManager, treasury } = await networkHelpers.loadFixture(deployPools);
    await feeManager.write.accrueProtocolFee({ value: 1000n * rao });
    // Bittensor reports 500 rao less than the account holds.
    await networkHelpers.setBalance(feeManager.address, 500n * rao);
    assert.equal(await feeManager.read.surplusTao(), 0n);
    await networkHelpers.setBalance(feeManager.address, 1000n * rao);
    const claim = await feeManager.write.claimProtocolFees();
    await viem.assertions.balancesHaveChanged(claim, [{ address: treasury.account.address, amount: 1000n * rao }]);
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
  });

  test("requires the admin to cancel a pending change and gives its replacement a fresh notice period", async () => {
    const { feeManager, admin, recipient } = await networkHelpers.loadFixture(deployPools);
    await feeManager.write.scheduleWithdrawalFeeUpdate([5], { account: admin.account });
    const [, firstDeadline] = await feeManager.read.pendingWithdrawalFeeUpdate();
    await viem.assertions.revertWithCustomError(
      feeManager.write.scheduleWithdrawalFeeUpdate([10], { account: admin.account }),
      feeManager, "FeeUpdateAlreadyScheduled",
    );
    await viem.assertions.revertWithCustomError(
      feeManager.write.cancelWithdrawalFeeUpdate({ account: recipient.account }), feeManager, "AccessControlUnauthorizedAccount",
    );
    await viem.assertions.emitWithArgs(
      feeManager.write.cancelWithdrawalFeeUpdate({ account: admin.account }),
      feeManager, "WithdrawalFeeUpdateCancelled", [5, firstDeadline],
    );
    await viem.assertions.revertWithCustomError(
      feeManager.write.cancelWithdrawalFeeUpdate({ account: admin.account }), feeManager, "NoScheduledFeeUpdate",
    );
    await feeManager.write.scheduleWithdrawalFeeUpdate([10], { account: admin.account });
    const [feeBps, secondDeadline] = await feeManager.read.pendingWithdrawalFeeUpdate();
    assert.equal(feeBps, 10);
    assert.ok(secondDeadline > firstDeadline);
    await networkHelpers.time.increaseTo(firstDeadline);
    await viem.assertions.revertWithCustomErrorWithArgs(
      publicClient.simulateContract({ ...feeManager, functionName: "executeWithdrawalFeeUpdate" }),
      feeManager, "FeeUpdateNotReady", [secondDeadline],
    );
    assert.equal(await feeManager.read.withdrawalFeeBps(), 0);
  });

  test("requires an admin handoff before the last admin can leave", async () => {
    const { feeManager, admin, recipient } = await networkHelpers.loadFixture(deployPools);
    const old = admin.account.address;
    const next = recipient.account.address;
    await viem.assertions.revertWithCustomError(
      feeManager.write.renounceRole([zeroHash, old], { account: admin.account }), feeManager, "LastAdmin");
    await viem.assertions.revertWithCustomError(
      feeManager.write.revokeRole([zeroHash, old], { account: admin.account }), feeManager, "LastAdmin");
    await viem.assertions.revertWithCustomError(
      feeManager.write.grantRole([zeroHash, next], { account: recipient.account }),
      feeManager, "AccessControlUnauthorizedAccount");
    await feeManager.write.grantRole([zeroHash, next], { account: admin.account });
    await feeManager.write.renounceRole([zeroHash, old], { account: admin.account });
    assert.equal(await feeManager.read.getRoleMemberCount([zeroHash]), 1n);
    await viem.assertions.revertWithCustomError(
      feeManager.write.scheduleWithdrawalFeeUpdate([5], { account: admin.account }),
      feeManager, "AccessControlUnauthorizedAccount");
    await applyFee(feeManager, 5, next);
    assert.equal(await feeManager.read.withdrawalFeeBps(), 5);
  });

  test("rejects a zero admin, a zero treasury, and its own address as treasury", async () => {
    const { deployer, feeManager, admin, treasury } = await networkHelpers.loadFixture(deployPools);
    const account = deployer.account.address;
    const implementation = await viem.deployContract("ConfluxiaRelayerManager");
    const nonce = await publicClient.getTransactionCount({ address: account });
    const ownAddress = getContractAddress({ from: account, nonce: BigInt(nonce) });
    const cases = [
      [zeroAddress, treasury.account.address, "InvalidRoleAccount"],
      [admin.account.address, zeroAddress, "InvalidTreasury"],
      [admin.account.address, ownAddress, "InvalidTreasury"],
    ] as const;

    for (const [feeAdmin, feeTreasury, expectedError] of cases) {
      const data = await encodeManagerDeployment(implementation.address, [feeAdmin, feeTreasury, 727, word(727n), zeroAddress]);
      await viem.assertions.revertWithCustomError(publicClient.call({ account, data }), feeManager, expectedError);
    }
  });

  test("rejects treasury updates by non-admins and invalid treasury addresses", async () => {
    const { feeManager, admin, recipient, treasury } = await networkHelpers.loadFixture(deployPools);
    await viem.assertions.revertWithCustomError(
      feeManager.write.setFeeTreasury([recipient.account.address], { account: treasury.account }),
      feeManager, "AccessControlUnauthorizedAccount",
    );
    for (const address of [zeroAddress, feeManager.address]) {
      await viem.assertions.revertWithCustomError(
        feeManager.write.setFeeTreasury([address], { account: admin.account }), feeManager, "InvalidTreasury",
      );
    }
    assert.equal(getAddress(await feeManager.read.feeTreasury()), getAddress(treasury.account.address));
  });

  test("recovers accrued fees by replacing a treasury that rejects payment", async () => {
    const { feeManager, taoPool, admin, recipient, relayer, treasury } = await networkHelpers.loadFixture(deployPools);
    const refusingTreasury = await viem.deployContract("BadRecipient");
    const initialTreasury = getAddress(treasury.account.address);
    const nextTreasury = getAddress(relayer.account.address);

    await applyFee(feeManager, 10, admin.account.address);
    await taoPool.write.deposit([word(1n)], { value: denomination });
    const root = await taoPool.read.getLastRoot();
    await taoPool.write.withdraw(withdrawalArgs(root, word(11n), recipient.account.address, relayer.account.address));
    await viem.assertions.emitWithArgs(
      feeManager.write.setFeeTreasury([refusingTreasury.address], { account: admin.account }),
      feeManager, "FeeTreasuryUpdated", [initialTreasury, getAddress(refusingTreasury.address)],
    );
    await viem.assertions.revertWithCustomError(feeManager.write.claimProtocolFees(), feeManager, "TreasuryTransferFailed");
    assert.equal(await feeManager.read.accruedProtocolFees(), maxFee);

    await feeManager.write.setFeeTreasury([nextTreasury], { account: admin.account });
    assert.equal(await feeManager.read.accruedProtocolFees(), maxFee);
    const claim = await feeManager.write.claimProtocolFees({ account: recipient.account });
    await viem.assertions.emitWithArgs(claim, feeManager, "ProtocolFeesClaimed", [nextTreasury, maxFee]);
    await viem.assertions.balancesHaveChanged(claim, [
      { address: initialTreasury, amount: 0n },
      { address: refusingTreasury.address, amount: 0n },
      { address: nextTreasury, amount: maxFee },
    ]);
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
  });

  test("records the actual claim recipient when the treasury updates its address during payment", async () => {
    const { treasury } = await networkHelpers.loadFixture(deployPools);
    const rotatingTreasury = await viem.deployContract("RotatingFeeTreasury");
    const feeManager = await deployManager(viem, [rotatingTreasury.address, rotatingTreasury.address, 727, word(727n), zeroAddress]);
    const newTreasury = getAddress(treasury.account.address);
    const claimRecipient = getAddress(rotatingTreasury.address);
    await rotatingTreasury.write.configure([feeManager.address, newTreasury]);
    await feeManager.write.accrueProtocolFee({ value: maxFee });

    const claim = await feeManager.write.claimProtocolFees();
    await viem.assertions.emitWithArgs(claim, feeManager, "FeeTreasuryUpdated", [claimRecipient, newTreasury]);
    await viem.assertions.emitWithArgs(claim, feeManager, "ProtocolFeesClaimed", [claimRecipient, maxFee]);
    await viem.assertions.balancesHaveChanged(claim, [
      { address: claimRecipient, amount: maxFee },
      { address: newTreasury, amount: 0n },
    ]);
    assert.equal(await feeManager.read.feeTreasury(), newTreasury);
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
  });

  test("rounds fee quotes down and handles uint256.max without overflow", async () => {
    const { feeManager, admin } = await networkHelpers.loadFixture(deployPools);
    await applyFee(feeManager, 10, admin.account.address);
    for (const [amount, expected] of [[0n, 0n], [1_000n * rao - 1n, 0n], [1_501n * rao, rao], [maxUint256, maxUint256 / 1_000n / rao * rao]]) {
      assert.equal(await feeManager.read.protocolFee([amount]), expected);
    }
  });

  test("rejects a fee contribution without native currency", async () => {
    const { feeManager } = await networkHelpers.loadFixture(deployPools);
    await viem.assertions.revertWithCustomError(feeManager.write.accrueProtocolFee(), feeManager, "EmptyProtocolFee");
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
  });

  test("aggregates fees from two denominations while each TAO pool keeps its own deposits and notes", async () => {
    const { feeManager, taoPool, taoArgs, admin, recipient, relayer, treasury } = await networkHelpers.loadFixture(deployPools);
    const [verifier, hasher, , height] = taoArgs;
    const largerDenomination = parseEther("10");
    const largerPool = await viem.deployContract(
      "TAOConfluxia", [verifier, hasher, largerDenomination, height, feeManager.address],
    );
    const recipientAddress = recipient.account.address;
    const relayerAddress = relayer.account.address;
    const treasuryAddress = getAddress(treasury.account.address);
    for (const pool of [taoPool, largerPool]) {
      assert.equal(getAddress(await pool.read.feeManager()), getAddress(feeManager.address));
    }

    await taoPool.write.deposit([word(1n)], { value: denomination });
    await taoPool.write.deposit([word(2n)], { value: denomination });
    await largerPool.write.deposit([word(3n)], { value: largerDenomination });
    const root = await taoPool.read.getLastRoot();
    const largerRoot = await largerPool.read.getLastRoot();
    assert.equal(await largerPool.read.isKnownRoot([root]), false);
    await applyFee(feeManager, 10, admin.account.address);

    const nullifier = word(11n);
    const first = await taoPool.write.withdraw(withdrawalArgs(root, nullifier, recipientAddress, relayerAddress));
    await viem.assertions.emitWithArgs(first, feeManager, "ProtocolFeeAccrued", [getAddress(taoPool.address), maxFee]);
    await viem.assertions.balancesHaveChanged(first, [
      { address: taoPool.address, amount: -denomination },
      { address: largerPool.address, amount: 0n },
      { address: feeManager.address, amount: maxFee },
      { address: recipientAddress, amount: denomination - maxFee - relayerFee },
      { address: relayerAddress, amount: relayerFee },
      { address: treasuryAddress, amount: 0n },
    ]);
    assert.equal(await taoPool.read.isSpent([nullifier]), true);
    assert.equal(await largerPool.read.isSpent([nullifier]), false);

    const largerFee = largerDenomination / 1_000n;
    const second = await largerPool.write.withdraw(withdrawalArgs(largerRoot, word(12n), recipientAddress, relayerAddress));
    await viem.assertions.emitWithArgs(second, feeManager, "ProtocolFeeAccrued", [getAddress(largerPool.address), largerFee]);
    await viem.assertions.balancesHaveChanged(second, [
      { address: largerPool.address, amount: -largerDenomination },
      { address: feeManager.address, amount: largerFee },
      { address: recipientAddress, amount: largerDenomination - largerFee - relayerFee },
    ]);

    await applyFee(feeManager, 0, admin.account.address);
    const combinedFees = maxFee + largerFee;
    assert.equal(await feeManager.read.accruedProtocolFees(), combinedFees);
    const claim = await feeManager.write.claimProtocolFees({ account: recipient.account });
    await viem.assertions.emitWithArgs(claim, feeManager, "ProtocolFeesClaimed", [treasuryAddress, combinedFees]);
    await viem.assertions.balancesHaveChanged(claim, [
      { address: treasuryAddress, amount: combinedFees },
      { address: feeManager.address, amount: -combinedFees },
    ]);
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
    assert.equal(await publicClient.getBalance({ address: taoPool.address }), denomination);

    const third = await taoPool.write.withdraw(withdrawalArgs(root, word(13n), recipientAddress, relayerAddress));
    await viem.assertions.balancesHaveChanged(third, [
      { address: taoPool.address, amount: -denomination },
      { address: recipientAddress, amount: denomination - relayerFee },
    ]);
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
  });

  test("charges nothing below the rounding threshold and one rao at the threshold", async () => {
    const { feeManager, taoArgs, admin, recipient, relayer } = await networkHelpers.loadFixture(deployPools);
    const [verifier, hasher, , height] = taoArgs;
    await applyFee(feeManager, 10, admin.account.address);
    for (const [amount, expectedFee] of [[999n * rao, 0n], [1_000n * rao, rao]]) {
      const pool = await viem.deployContract("TAOConfluxia", [verifier, hasher, amount, height, feeManager.address]);
      await pool.write.deposit([word(1n)], { value: amount });
      const root = await pool.read.getLastRoot();
      const withdrawal = withdrawalArgs(root, word(11n), recipient.account.address, relayer.account.address, 0n);
      const hash = await pool.write.withdraw(withdrawal);
      await viem.assertions.balancesHaveChanged(hash, [
        { address: recipient.account.address, amount: amount - expectedFee },
        { address: pool.address, amount: -amount },
        { address: feeManager.address, amount: expectedFee },
      ]);
      assert.equal(await feeManager.read.accruedProtocolFees(), expectedFee);
      const { logs } = await publicClient.waitForTransactionReceipt({ hash });
      const events = parseEventLogs({ abi: feeManager.abi, logs, eventName: "ProtocolFeeAccrued" });
      assert.deepEqual(events.map((event) => event.args.amount), expectedFee === 0n ? [] : [expectedFee]);
    }
  });

  test("applies the rate in force at withdrawal and preserves earlier fee accruals", async () => {
    const { feeManager, taoPool, admin, recipient, relayer } = await networkHelpers.loadFixture(deployPools);
    const recipientAddress = recipient.account.address;
    const relayerAddress = relayer.account.address;
    const poolAddress = getAddress(taoPool.address);
    await taoPool.write.deposit([word(1n)], { value: denomination });
    await taoPool.write.deposit([word(2n)], { value: denomination });
    const root = await taoPool.read.getLastRoot();
    const first = withdrawalArgs(root, word(11n), recipientAddress, relayerAddress);
    const second = withdrawalArgs(root, word(12n), recipientAddress, relayerAddress);

    await applyFee(feeManager, 1, admin.account.address);
    await feeManager.write.scheduleWithdrawalFeeUpdate([5], { account: admin.account });
    const [, executeAfter] = await feeManager.read.pendingWithdrawalFeeUpdate();
    const firstFee = denomination / 10_000n;
    await viem.assertions.emitWithArgs(
      taoPool.write.withdraw(first), feeManager, "ProtocolFeeAccrued", [poolAddress, firstFee],
    );
    await networkHelpers.time.increaseTo(executeAfter);
    await feeManager.write.executeWithdrawalFeeUpdate();
    await viem.assertions.revertWith(taoPool.write.withdraw(first), "The note has been already spent");
    assert.equal(await feeManager.read.accruedProtocolFees(), firstFee);

    const secondFee = 5n * firstFee;
    const hash = await taoPool.write.withdraw(second);
    await viem.assertions.emitWithArgs(hash, feeManager, "ProtocolFeeAccrued", [poolAddress, secondFee]);
    await viem.assertions.balancesHaveChanged(hash, [{ address: recipientAddress, amount: denomination - relayerFee - secondFee }]);
    assert.equal(await feeManager.read.accruedProtocolFees(), firstFee + secondFee);
  });

  test("rejects combined fees above the denomination and accepts the exact bound", async () => {
    const { feeManager, taoPool, admin, recipient, relayer } = await networkHelpers.loadFixture(deployPools);
    await taoPool.write.deposit([word(1n)], { value: denomination });
    const root = await taoPool.read.getLastRoot();
    const nullifier = word(11n);
    await applyFee(feeManager, 10, admin.account.address);
    const maximumRelayerFee = denomination - maxFee;
    const args = (fee: bigint) => withdrawalArgs(root, nullifier, recipient.account.address, relayer.account.address, fee);
    await viem.assertions.revertWithCustomError(
      taoPool.write.withdraw(args(maximumRelayerFee + rao)), taoPool, "CombinedFeesExceedDenomination",
    );
    assert.equal(await taoPool.read.isSpent([nullifier]), false);
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);

    const hash = await taoPool.write.withdraw(args(maximumRelayerFee));
    await viem.assertions.balancesHaveChanged(hash, [
      { address: relayer.account.address, amount: maximumRelayerFee },
      { address: recipient.account.address, amount: 0n },
      { address: feeManager.address, amount: maxFee },
    ]);
    assert.equal(await taoPool.read.isSpent([nullifier]), true);
    assert.equal(await feeManager.read.accruedProtocolFees(), maxFee);
  });

  test("rolls back forwarded fees and preserves earlier accruals when a withdrawal fails", async () => {
    const { feeManager, taoPool, admin, recipient, relayer } = await networkHelpers.loadFixture(deployPools);
    const badRecipient = await viem.deployContract("BadRecipient");
    const recipientAddress = recipient.account.address;
    const relayerAddress = relayer.account.address;
    await applyFee(feeManager, 10, admin.account.address);
    await taoPool.write.deposit([word(1n)], { value: denomination });
    await taoPool.write.deposit([word(2n)], { value: denomination });
    const root = await taoPool.read.getLastRoot();
    await taoPool.write.withdraw(withdrawalArgs(root, word(11n), recipientAddress, relayerAddress));

    const nullifier = word(12n);
    const valid = withdrawalArgs(root, nullifier, recipientAddress, relayerAddress);
    const [, ...inputs] = valid;
    const rejectedRecipient = withdrawalArgs(root, nullifier, badRecipient.address, relayerAddress);
    const rejectedRelayer = withdrawalArgs(root, nullifier, recipientAddress, badRecipient.address);
    await viem.assertions.revertWith(taoPool.write.withdraw(["0x", ...inputs]), "Invalid withdraw proof");
    await viem.assertions.revertWith(taoPool.write.withdraw(rejectedRecipient), "payment to _recipient did not go thru");
    await viem.assertions.revertWith(taoPool.write.withdraw(rejectedRelayer), "payment to _relayer did not go thru");
    assert.equal(await taoPool.read.isSpent([nullifier]), false);
    assert.equal(await feeManager.read.accruedProtocolFees(), maxFee);
    assert.equal(await publicClient.getBalance({ address: feeManager.address }), maxFee);
    assert.equal(await publicClient.getBalance({ address: taoPool.address }), denomination);

    await taoPool.write.withdraw(valid);
    assert.equal(await taoPool.read.isSpent([nullifier]), true);
    assert.equal(await feeManager.read.accruedProtocolFees(), 2n * maxFee);
  });

  test("retries a failed treasury claim, blocks reentry, and pays only tracked fees", async () => {
    const { taoArgs, admin, recipient, relayer } = await networkHelpers.loadFixture(deployPools);
    const treasury = await viem.deployContract("ReentrantFeeTreasury");
    const feeManager = await deployManager(viem, [admin.account.address, treasury.address, 727, word(727n), zeroAddress]);
    const [verifier, hasher, amount, height] = taoArgs;
    const taoPool = await viem.deployContract("TAOConfluxia", [verifier, hasher, amount, height, feeManager.address]);
    const excessBalance = 7n;
    await networkHelpers.setBalance(feeManager.address, excessBalance);
    await viem.assertions.revertWithCustomError(feeManager.write.claimProtocolFees(), feeManager, "NoFeesToClaim");

    await applyFee(feeManager, 10, admin.account.address);
    await taoPool.write.deposit([word(1n)], { value: denomination });
    const root = await taoPool.read.getLastRoot();
    await taoPool.write.withdraw(withdrawalArgs(root, word(11n), recipient.account.address, relayer.account.address));
    await viem.assertions.revertWithCustomError(feeManager.write.claimProtocolFees(), feeManager, "TreasuryTransferFailed");
    assert.equal(await feeManager.read.accruedProtocolFees(), maxFee);
    assert.equal(await publicClient.getBalance({ address: treasury.address }), 0n);

    await treasury.write.acceptPaymentsFrom([feeManager.address]);
    const claim = await feeManager.write.claimProtocolFees();
    await viem.assertions.balancesHaveChanged(claim, [
      { address: treasury.address, amount: maxFee },
      { address: feeManager.address, amount: -maxFee },
    ]);
    assert.equal(await treasury.read.reentryError(), toFunctionSelector("ReentrancyGuardReentrantCall()"));
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
    assert.equal(await publicClient.getBalance({ address: feeManager.address }), excessBalance);
    await viem.assertions.revertWithCustomError(feeManager.write.claimProtocolFees(), feeManager, "NoFeesToClaim");
  });
});

describe("ConfluxiaRelayerManager settlement", () => {
  test("settles and claims only whole rao", async () => {
    const { feeManager, admin, recipient, relayer, treasury } = await networkHelpers.loadFixture(deployPools);

    await feeManager.write.accrueProtocolFee({ value: rao });
    for (const value of [rao - 1n, rao + 1n]) {
      await viem.assertions.revertWithCustomError(
        feeManager.write.accrueProtocolFee({ value }),
        feeManager,
        "InvalidProtocolFeePrecision",
      );
    }
    assert.equal(await feeManager.read.accruedProtocolFees(), rao);
    assert.equal(await publicClient.getBalance({ address: feeManager.address }), rao);

    const poolDenomination = 1_501n * rao;
    const hasher = await viem.deployContract("MockFieldHasher");
    const verifier = await viem.deployContract("MockInputVerifier");
    const pool = await viem.deployContract("TAOConfluxia", [
      verifier.address, hasher.address, poolDenomination, treeHeight, feeManager.address,
    ]);
    const { bytecode } = await artifacts.readArtifact("TAOConfluxia");
    const data = encodeDeployData({ abi: pool.abi, bytecode, args: [
      verifier.address, hasher.address, poolDenomination + 1n, treeHeight, feeManager.address] });
    await viem.assertions.revertWithCustomErrorWithArgs(
      publicClient.call({ data }), pool, "InvalidPrecision", [poolDenomination + 1n]);
    await applyFee(feeManager, 10, admin.account.address);
    assert.equal(await feeManager.read.protocolFee([999n * rao]), 0n);
    assert.equal(await feeManager.read.protocolFee([poolDenomination]), rao);

    await pool.write.deposit([word(1n)], { value: poolDenomination });
    const root = await pool.read.getLastRoot();
    await viem.assertions.revertWithCustomErrorWithArgs(
      pool.write.withdraw(withdrawalArgs(root, word(11n), recipient.account.address, relayer.account.address, 1n)),
      pool, "InvalidPrecision", [1n]);
    const withdrawal = await pool.write.withdraw(withdrawalArgs(root, word(11n), recipient.account.address, relayer.account.address, 0n));
    await viem.assertions.balancesHaveChanged(withdrawal, [
      { address: feeManager.address, amount: rao },
      { address: recipient.account.address, amount: poolDenomination - rao },
    ]);

    const settledFees = 2n * rao;
    assert.equal(await feeManager.read.accruedProtocolFees(), settledFees);
    const claim = await feeManager.write.claimProtocolFees();
    await viem.assertions.emitWithArgs(claim, feeManager, "ProtocolFeesClaimed", [
      getAddress(treasury.account.address), settledFees,
    ]);
    await viem.assertions.balancesHaveChanged(claim, [
      { address: treasury.account.address, amount: settledFees },
      { address: feeManager.address, amount: -settledFees },
    ]);
    assert.equal(await feeManager.read.accruedProtocolFees(), 0n);
  });
});
