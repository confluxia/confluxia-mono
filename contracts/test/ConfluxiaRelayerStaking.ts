import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { artifacts, network } from "hardhat";
import { getAddress, pad, toHex, zeroAddress, zeroHash } from "viem";
import { deployManager, encodeManagerDeployment } from "./helpers/deploy-manager.js";

const { viem, networkHelpers: helpers } = await network.create("default");
const client = await viem.getPublicClient();
const { revertWithCustomError: rejects } = viem.assertions;
const word = (n: bigint) => toHex(n, { size: 32 });
const unit = 10n ** 9n;
const day = 86400n;

async function fixture() {
  const [admin, freezer, alice, bob, treasury] = (await viem.getWalletClients()).map(w => w.account);
  const m = await deployManager(viem, [admin.address, treasury.address, 727, word(727n), freezer.address]);
  const { deployedBytecode } = await artifacts.readArtifact("RelayPrecompiles");
  for (const address of ["0x805", "0x808", "0x80c"] as const) {
    await helpers.setCode(pad(address, { size: 20 }), deployedBytecode);
  }
  const stake = await viem.getContractAt("RelayPrecompiles", pad("0x805", { size: 20 }));
  const prices = await viem.getContractAt("RelayPrecompiles", pad("0x808", { size: 20 }));
  const role = await m.read.FREEZER_ROLE();
  const subnet = await viem.getContractAt("RelayPrecompiles", pad("0x803", { size: 20 }));
  return { m, subnet, admin, freezer, alice, bob, treasury, stake, prices, role };
}

describe("ConfluxiaRelayerManager staking", () => {
  test("keeps the share price fair after the supply is stripped with reused donations", async () => {
    const { m, admin, alice, bob, stake } = await helpers.loadFixture(fixture);
    const minimum = 10n ** 8n; // About 0.0001 TAO, the smallest transfer that Bittensor accepts.
    const loan = 10n ** 12n;
    const deposit = 10n ** 12n;
    const held = () => stake.read.custody() as Promise<bigint>;
    const donate = async (amount: bigint) => stake.write.setCustody([await held() + amount]);
    const unlock = () => helpers.time.increase(7n * day);

    // Each cycle the next account stakes while a donation inflates the price. The previous one exits with the donation.
    let [holder, next] = [alice, bob];
    await m.write.stake([minimum, 0n], { account: holder });
    await m.write.requestExit({ account: holder });
    for (let cycle = 0; cycle < 6; cycle++) {
      await donate(loan);
      try {
        await m.write.stake([minimum, 0n], { account: next });
      } catch {
        break; // The deposit is now worth less than one share.
      }
      await m.write.requestExit({ account: next });
      await unlock();
      await m.write.exit({ account: holder });
      [holder, next] = [next, holder];
    }
    await unlock();

    // The unlocked attacker raises the price just before a victim's deposit, then exits.
    const supply = await m.read.totalShares();
    await donate(supply * deposit / 2n < deposit ? supply * deposit / 2n : deposit);
    await m.write.stake([deposit, 1n], { account: admin });
    if (await m.read.shares([holder.address]) > 0n) await m.write.exit({ account: holder });
    const claim = await m.read.alpha([admin.address]);
    assert(claim >= deposit - deposit / 10n ** 6n, `victim keeps ${claim} of ${deposit}, supply was ${supply}`);
  });

  test("leaves alpha that predates the first deposit out of reach", async () => {
    const { m, alice, stake } = await helpers.loadFixture(fixture);
    await stake.write.setCustody([10n ** 12n]);
    await m.write.stake([10n ** 10n, 1n], { account: alice });
    const claim = await m.read.alpha([alice.address]);
    assert(claim <= 10n ** 10n && claim >= 10n ** 10n - 10_000n, `claim is ${claim}`);
    await m.write.requestExit({ account: alice });
    await helpers.time.increase(7n * day);
    await viem.assertions.emitWithArgs(m.write.exit({ account: alice }), m, "Exited", [getAddress(alice.address), claim]);
  });

  test("rejects invalid delegation and overlapping roles at deployment", async () => {
    const { m, admin, treasury } = await helpers.loadFixture(fixture);
    const implementation = await viem.deployContract("ConfluxiaRelayerManager");
    for (const [netuid, delegate, signer, reason] of [
      [727, zeroHash, zeroAddress, "InvalidDelegate"], [0, word(727n), zeroAddress, "InvalidDelegate"],
      [727, word(727n), admin.address, "ConflictingRoles"],
    ] as const) {
      const data = await encodeManagerDeployment(implementation.address, [admin.address, treasury.address, netuid, delegate, signer]);
      await rejects(client.call({ account: admin, data }), m, reason);
    }
  });

  test("separates roles, prevents invalid grants and revokes freezer access immediately", async () => {
    const { m, freezer, admin, alice, bob, role } = await helpers.loadFixture(fixture);
    assert.equal(await m.read.getRoleAdmin([role]), zeroHash);
    await rejects(m.write.grantRole([role, admin.address]), m, "ConflictingRoles");
    await rejects(m.write.grantRole([zeroHash, freezer.address]), m, "ConflictingRoles");
    for (const invalid of [zeroAddress, m.address]) {
      await rejects(m.write.grantRole([zeroHash, invalid]), m, "InvalidRoleAccount");
    }
    await rejects(m.write.setFeeTreasury([bob.address], { account: freezer }), m, "AccessControlUnauthorizedAccount");
    await rejects(m.write.setExitDelay([day], { account: freezer }), m, "AccessControlUnauthorizedAccount");
    await rejects(m.write.grantRole([role, bob.address], { account: freezer }), m, "AccessControlUnauthorizedAccount");
    await m.write.stake([100n, 1n], { account: alice });
    await m.write.revokeRole([role, freezer.address]);
    await rejects(m.write.freeze([alice.address, word(1n)], { account: freezer }), m, "AccessControlUnauthorizedAccount");
    await m.write.grantRole([role, bob.address]);
    await m.write.freeze([alice.address, word(1n)], { account: bob });
    await rejects(m.write.resolve([alice.address, word(1n)], { account: bob }), m, "AccessControlUnauthorizedAccount");
    await m.write.resolve([alice.address, word(1n)]);
  });

  test("limits the delay and snapshots it at request time, including the unlock boundary", async () => {
    const { m, alice, bob, stake } = await helpers.loadFixture(fixture);
    assert.equal(await m.read.exitDelay(), 7n * day);
    for (const invalid of [0n, 3599n, 365n * day + 1n]) {
      await rejects(m.write.setExitDelay([invalid]), m, "InvalidTimelock");
    }
    await rejects(m.write.requestExit({ account: alice }), m, "InvalidPosition");
    await rejects(m.write.exit({ account: alice }), m, "ExitLocked");
    for (const account of [alice, bob]) await m.write.stake([100n, 1n], { account });
    await m.write.requestExit({ account: alice });
    const first = await m.read.unlockAt([alice.address]);
    assert.equal(first, (await client.getBlock()).timestamp + 7n * day);
    await viem.assertions.emitWithArgs(m.write.setExitDelay([3600n]), m, "ExitDelayUpdated", [day * 7n, 3600n]);
    await m.write.requestExit({ account: bob });
    const second = await m.read.unlockAt([bob.address]);
    assert.equal(second, (await client.getBlock()).timestamp + 3600n);
    await m.write.setExitDelay([365n * day]);
    assert.equal(await m.read.exitDelay(), 3600n);
    const [pendingDelay, effectiveAt] = await m.read.pendingExitDelay();
    assert.equal(pendingDelay, 365n * day);
    assert.equal(effectiveAt, (await client.getBlock()).timestamp + day);
    assert.equal(await m.read.unlockAt([alice.address]), first);
    assert.equal(await m.read.unlockAt([bob.address]), second);
    assert.equal(await m.read.WITHDRAWAL_FEE_DELAY(), day);
    await rejects(m.write.requestExit({ account: bob }), m, "InvalidPosition");
    await rejects(m.write.stake([1n, 1n], { account: bob }), m, "InvalidPosition");
    await helpers.time.setNextBlockTimestamp(second - 1n);
    await rejects(m.write.exit({ account: bob }), m, "ExitLocked");
    await helpers.time.setNextBlockTimestamp(second);
    await m.write.exit({ account: bob });
    assert.equal(await stake.read.destination(), pad(bob.address, { size: 32 }).toLowerCase());
    assert.equal(await m.read.unlockAt([bob.address]), 0n);
    await rejects(m.write.exit({ account: bob }), m, "ExitLocked");
  });

  test("lets a running exit adopt a shorter delay, but never a longer one", async () => {
    const { m, freezer, alice } = await helpers.loadFixture(fixture);
    await m.write.stake([100n, 1n], { account: alice });
    await m.write.requestExit({ account: alice });
    await rejects(m.write.requestExit({ account: alice }), m, "InvalidPosition");
    await m.write.setExitDelay([day]);
    await m.write.freeze([alice.address, word(1n)], { account: freezer });
    await rejects(m.write.requestExit({ account: alice }), m, "InvalidPosition");
    await m.write.resolve([alice.address, word(1n)]);
    await m.write.requestExit({ account: alice });
    const unlock = await m.read.unlockAt([alice.address]);
    assert.equal(unlock, (await client.getBlock()).timestamp + day);
    await rejects(m.write.requestExit({ account: alice }), m, "InvalidPosition");
    await helpers.time.setNextBlockTimestamp(unlock);
    await m.write.exit({ account: alice });
  });

  test("gives a resolved operator the notice of a delay increase that it missed while frozen", async () => {
    const { m, freezer, alice, bob } = await helpers.loadFixture(fixture);
    const freeze = (id: bigint) => m.write.freeze([alice.address, word(id)], { account: freezer });
    for (const account of [alice, bob]) await m.write.stake([100n, 1n], { account });
    await freeze(1n);
    await m.write.setExitDelay([365n * day]);
    await helpers.time.increase(2n * day);
    await m.write.resolve([alice.address, word(1n)]);
    // A new freeze within the notice does not take the earlier delay away.
    await freeze(2n);
    await helpers.time.increase(2n * day);
    await m.write.resolve([alice.address, word(2n)]);
    const snapshot = await helpers.takeSnapshot();
    const unlocks = async (account: typeof alice) => {
      await m.write.requestExit({ account });
      return await m.read.unlockAt([account.address]) - (await client.getBlock()).timestamp;
    };
    assert.equal(await unlocks(alice), 7n * day);
    assert.equal(await unlocks(bob), 365n * day);
    await snapshot.restore();
    await helpers.time.increase(day);
    assert.equal(await unlocks(alice), 365n * day);
  });

  test("freezes an exiting position, rejects replay and restores the original exit", async () => {
    const { m, freezer, alice } = await helpers.loadFixture(fixture);
    const freeze = (id: bigint) => m.write.freeze([alice.address, word(id)], { account: freezer });
    await rejects(freeze(1n), m, "InvalidPosition");
    await m.write.stake([100n, 0n], { account: alice });
    await rejects(freeze(0n), m, "InvalidEvidence");
    await freeze(1n);
    await rejects(freeze(2n), m, "InvalidPosition");
    await rejects(m.write.stake([1n, 1n], { account: alice }), m, "InvalidPosition");
    await rejects(m.write.requestExit({ account: alice }), m, "InvalidPosition");
    await rejects(m.write.resolve([alice.address, word(2n)]), m, "InvalidEvidence");
    await m.write.resolve([alice.address, word(1n)]);
    await rejects(freeze(1n), m, "InvalidEvidence");
    await m.write.requestExit({ account: alice });
    await freeze(2n);
    await helpers.time.increase(8n * day);
    await rejects(m.write.exit({ account: alice }), m, "ExitLocked");
    await m.write.resolve([alice.address, word(2n)]);
    await m.write.exit({ account: alice });
    assert.equal(await m.read.totalShares(), 0n);
  });

  test("credits actual receipts, shares emissions and losses, and rolls back slippage", async () => {
    const { m, alice, bob, stake } = await helpers.loadFixture(fixture);
    await rejects(m.write.stake([0n, 0n]), m, "InvalidPosition");
    await stake.write.configure([1n, false, false]);
    await rejects(m.write.stake([1n, 0n]), m, "InvalidStakeTransfer");
    await rejects(m.write.stake([101n, 101n * unit]), m, "InsufficientShares");
    assert.equal(await stake.read.custody(), 0n);
    await m.write.stake([101n, 100n * unit], { account: alice });
    await stake.write.setCustody([200n]);
    await m.write.stake([101n, 50n * unit], { account: bob });
    // The virtual shares keep the remainder of at most one rao.
    assert.equal(await m.read.alpha([alice.address]), 199n);
    assert.equal(await m.read.alpha([bob.address]), 99n);
    await stake.write.setCustody([150n]);
    assert.equal(await m.read.alpha([bob.address]), 50n);
    await stake.write.setCustody([0n]);
    await rejects(m.write.stake([101n, 1n]), m, "CustodyLost");
  });

  test("preserves shares and the original deadline on failed and no-op transfers", async () => {
    const { m, stake } = await helpers.loadFixture(fixture);
    await stake.write.configure([0n, true, false]);
    await rejects(m.write.stake([10n, 0n]), m, "InvalidStakeTransfer");
    await stake.write.configure([0n, false, true]);
    await m.write.stake([10n, 1n]);
    await m.write.requestExit();
    await helpers.time.increase(7n * day);
    await rejects(m.write.exit(), m, "InvalidStakeTransfer");
    assert.equal(await m.read.totalShares(), 10n * unit);
    await stake.write.configure([0n, false, false]);
    await m.write.exit();
    assert.equal(await m.read.balance(), 0n);
  });

  test("uses the lowest alpha valuation and disables capacity on freeze or exit", async () => {
    const { m, alice, prices, freezer } = await helpers.loadFixture(fixture);
    const capacity = () => m.read.capacity([alice.address]);
    assert.equal(await capacity(), 0n);
    await m.write.stake([unit, 1n], { account: alice });
    const tao = unit * unit;
    for (const [spot, moving, sale, expected] of [
      [1n, 0n, 2n, 0n], [0n, 1n, 2n, 0n], [1n, 2n, 0n, 0n],
      [2n, 3n, 1n, 1n], [2n, 1n, 3n, 1n], [1n, 3n, 2n, 1n],
    ]) {
      await prices.write.prices([spot * tao, moving * tao, sale * unit]);
      assert.equal(await capacity(), expected * tao);
    }
    await m.write.freeze([alice.address, word(1n)], { account: freezer });
    assert.equal(await capacity(), 0n);
    await m.write.resolve([alice.address, word(1n)]);
    await m.write.requestExit({ account: alice });
    assert.equal(await capacity(), 0n);
  });

  test("keeps treasury claims and pending fee changes independent from frozen collateral", async () => {
    const { m, alice, freezer } = await helpers.loadFixture(fixture);
    await m.write.stake([unit, 1n], { account: alice });
    await m.write.scheduleWithdrawalFeeUpdate([5]);
    const [, execution] = await m.read.pendingWithdrawalFeeUpdate();
    await m.write.setExitDelay([3600n]);
    await m.write.freeze([alice.address, word(1n)], { account: freezer });
    await m.write.accrueProtocolFee({ value: unit });
    await m.write.claimProtocolFees({ account: alice });
    assert.equal(await m.read.accruedProtocolFees(), 0n);
    assert.equal(await m.read.alpha([alice.address]), unit);
    assert.equal(await m.read.frozen([alice.address]), word(1n));
    await helpers.time.increase(3600n);
    await rejects(m.write.executeWithdrawalFeeUpdate(), m, "FeeUpdateNotReady");
    await helpers.time.increaseTo(execution);
    await m.write.executeWithdrawalFeeUpdate();
    assert.equal(await m.read.withdrawalFeeBps(), 5);
  });

  test("disables staking on a fee-only manager", async () => {
    const { admin, treasury } = await helpers.loadFixture(fixture);
    const m = await deployManager(viem, [admin.address, treasury.address, 0, zeroHash, zeroAddress]);
    assert.equal(await m.read.NETUID(), 0);
    await rejects(m.write.stake([1n, 1n]), m, "StakingDisabled");
    await rejects(m.write.scheduleDelegateUpdate([word(1n)]), m, "StakingDisabled");
    await m.write.accrueProtocolFee({ value: unit });
    await m.write.claimProtocolFees();
    assert.equal(await m.read.getRoleMemberCount([await m.read.FREEZER_ROLE()]), 0n);
  });

  for (const netuid of [42, 65_535]) {
    test(`stakes, values and exits on netuid ${netuid}`, async () => {
      const local = await network.create("default");
      const [admin, treasury, operator] = (await local.viem.getWalletClients()).map(w => w.account);
      const m = await deployManager(local.viem, [
        admin.address, treasury.address, netuid, word(727n), zeroAddress,
      ]);
      const { deployedBytecode } = await artifacts.readArtifact("RelayPrecompiles");
      for (const address of ["0x805", "0x808", "0x80c"] as const) {
        const target = pad(address, { size: 20 });
        await local.networkHelpers.setCode(target, deployedBytecode);
        // The mock rejects calls for any other subnet.
        await (await local.viem.getContractAt("RelayPrecompiles", target)).write.setSubnet([BigInt(netuid)]);
      }
      const prices = await local.viem.getContractAt("RelayPrecompiles", pad("0x808", { size: 20 }));
      await prices.write.prices([unit * unit, unit * unit, unit]);
      assert.equal(await m.read.NETUID(), netuid);
      await m.write.stake([unit, 1n], { account: operator });
      assert.equal(await m.read.capacity([operator.address]), unit * unit);
      await m.write.requestExit({ account: operator });
      await local.networkHelpers.time.increase(7n * day);
      await m.write.exit({ account: operator });
      assert.equal(await m.read.balance(), 0n);
    });
  }

  test("rolls back excess credit without changing another operator's position", async () => {
    const { m, alice, bob, stake } = await helpers.loadFixture(fixture);
    await m.write.stake([100n, 1n], { account: alice });
    await stake.write.setExtra([3n]);
    await rejects(m.write.stake([10n, 0n], { account: bob }), m, "InvalidStakeTransfer");
    assert.equal(await m.read.balance(), 100n);
    assert.equal(await m.read.alpha([alice.address]), 100n);
    assert.equal(await m.read.shares([bob.address]), 0n);
    assert.equal(await m.read.totalShares(), 100n * unit);
  });

  test("preserves a rounded-to-zero exit and allows retry after custody recovers", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    await m.write.stake([1n, 1n], { account: alice });
    await m.write.stake([99n, 1n], { account: bob });
    await m.write.requestExit({ account: alice });
    const deadline = await m.read.unlockAt([alice.address]);
    await stake.write.setCustody([99n]);
    await helpers.time.increaseTo(deadline);
    await rejects(m.write.exit({ account: alice }), m, "InvalidPosition");
    assert.equal(await m.read.unlockAt([alice.address]), deadline);
    assert.equal(await m.read.shares([alice.address]), unit);
    assert.equal(await m.read.totalShares(), 100n * unit);
    await stake.write.setCustody([100n]);
    await m.write.exit({ account: alice });
    assert.equal(await m.read.alpha([bob.address]), 99n);
    assert.equal(await m.read.balance(), 99n);
  });

  test("conserves custody through top-ups, fractional rewards and the last exit", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    await m.write.stake([1n, unit], { account: alice });
    await m.write.stake([1n, unit], { account: alice });
    await m.write.stake([1n, unit], { account: bob });
    await stake.write.setCustody([5n]);
    assert.equal(await m.read.alpha([alice.address]), 3n);
    assert.equal(await m.read.alpha([bob.address]), 1n);
    for (const account of [alice, bob]) await m.write.requestExit({ account });
    await helpers.time.increase(7n * day);
    await m.write.exit({ account: alice });
    assert.equal(await m.read.balance(), 2n);
    assert.equal(await m.read.alpha([bob.address]), 1n);
    await m.write.exit({ account: bob });
    // One rao of the reward stays with the virtual shares.
    assert.equal(await m.read.balance(), 1n);
    assert.equal(await m.read.totalShares(), 0n);
    assert.equal(await m.read.alpha([alice.address]), 0n);
    await m.write.stake([1n, 1n], { account: alice });
    assert.equal(await m.read.shares([alice.address]), unit / 2n);
  });

  test("rejects zero-share deposits even when the caller sets no minimum", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    await m.write.stake([1n, 1n], { account: alice });
    await stake.write.setCustody([2n * unit]);
    await rejects(m.write.stake([1n, 0n], { account: bob }), m, "InsufficientShares");
    assert.equal(await m.read.balance(), 2n * unit);
    assert.equal(await m.read.shares([bob.address]), 0n);
  });

  test("quotes the largest uint64 position and refuses to truncate larger balances", async () => {
    const { m, stake, prices, alice } = await helpers.loadFixture(fixture);
    const max = (1n << 64n) - 1n;
    await m.write.stake([max, 1n], { account: alice });
    await prices.write.prices([unit * unit, unit * unit, max]);
    assert.equal(await m.read.capacity([alice.address]), max * unit);
    await stake.write.setCustody([max + 3n]);
    assert.equal(await m.read.capacity([alice.address]), 0n);
    assert.equal(await m.read.alpha([alice.address]), max + 2n);
  });

  test("prevents cross-operator evidence replay and keeps existing freezes after key rotation", async () => {
    const { m, alice, bob, admin, freezer, role } = await helpers.loadFixture(fixture);
    for (const account of [alice, bob]) await m.write.stake([100n, 1n], { account });
    const evidence = word(42n);
    await rejects(m.write.freeze([alice.address, evidence], { account: admin }), m, "AccessControlUnauthorizedAccount");
    await m.write.freeze([alice.address, evidence], { account: freezer });
    await m.write.revokeRole([role, freezer.address]);
    await m.write.grantRole([role, bob.address]);
    assert.equal(await m.read.frozen([alice.address]), evidence);
    await rejects(m.write.resolve([bob.address, evidence]), m, "InvalidEvidence");
    await m.write.resolve([alice.address, evidence]);
    await rejects(m.write.resolve([alice.address, evidence]), m, "InvalidEvidence");
    await rejects(m.write.freeze([bob.address, evidence], { account: bob }), m, "InvalidEvidence");
    assert.equal(await m.read.frozen([bob.address]), zeroHash);
  });

  test("keeps a pending exit intact when the transfer precompile explicitly reverts", async () => {
    const { m, stake, alice } = await helpers.loadFixture(fixture);
    await m.write.stake([100n, 1n], { account: alice });
    await m.write.requestExit({ account: alice });
    const deadline = await m.read.unlockAt([alice.address]);
    await stake.write.configure([0n, true, false]);
    await helpers.time.increaseTo(deadline);
    await rejects(m.write.exit({ account: alice }), m, "InvalidStakeTransfer");
    assert.equal(await m.read.unlockAt([alice.address]), deadline);
    assert.equal(await m.read.alpha([alice.address]), 100n);
    await stake.write.configure([0n, false, false]);
    await m.write.exit({ account: alice });
    assert.equal(await m.read.totalShares(), 0n);
  });

  test("applies an exit delay increase only after a day and lets a later call cancel it", async () => {
    const { m, alice } = await helpers.loadFixture(fixture);
    await m.write.stake([100n, 1n], { account: alice });
    await m.write.setExitDelay([30n * day]);
    const [, first] = await m.read.pendingExitDelay();
    await helpers.time.increaseTo(first - 1n);
    assert.equal(await m.read.exitDelay(), 7n * day);
    await helpers.time.increaseTo(first);
    assert.equal(await m.read.exitDelay(), 30n * day);
    await m.write.setExitDelay([40n * day]);
    await m.write.setExitDelay([30n * day]);
    await helpers.time.increase(2n * day);
    assert.equal(await m.read.exitDelay(), 30n * day);
    await m.write.requestExit({ account: alice });
    assert.equal(await m.read.unlockAt([alice.address]), (await client.getBlock()).timestamp + 30n * day);
  });

  test("tolerates rounding on deposits and exits without overcrediting", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    await m.write.stake([1000n, 1n], { account: alice });
    await stake.write.setExtra([2n]);
    await m.write.stake([1000n, 1n], { account: bob });
    assert.equal(await m.read.shares([bob.address]), 1000n * unit);
    for (const account of [alice, bob]) await m.write.requestExit({ account });
    await helpers.time.increase(7n * day);
    await stake.write.setExitDust([3n]);
    await rejects(m.write.exit({ account: alice }), m, "InvalidStakeTransfer");
    await stake.write.setExitDust([1n]);
    await m.write.exit({ account: alice });
    await m.write.exit({ account: bob });
    assert.equal(await m.read.totalShares(), 0n);
    assert.equal(await m.read.recordedCustody(), 0n);
  });

  test("follows a swapped delegate hotkey and pauses staking and exits meanwhile", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    const next = word(999n);
    await m.write.stake([1000n, 1n], { account: alice });
    await m.write.requestExit({ account: alice });
    await helpers.time.increase(7n * day);
    await rejects(m.write.scheduleDelegateUpdate([next], { account: bob }), m, "AccessControlUnauthorizedAccount");
    for (const invalid of [zeroHash, word(727n)]) {
      await rejects(m.write.scheduleDelegateUpdate([invalid]), m, "InvalidDelegate");
    }
    await rejects(m.write.executeDelegateUpdate(), m, "NoScheduledUpdate");
    await m.write.scheduleDelegateUpdate([next]);
    await rejects(m.write.scheduleDelegateUpdate([next]), m, "UpdateAlreadyScheduled");
    await rejects(m.write.executeDelegateUpdate(), m, "UpdateNotReady");
    await helpers.time.increase(day);
    await stake.write.swapHotkey([next]);
    await rejects(m.write.stake([1n, 0n], { account: bob }), m, "CustodyLost");
    await rejects(m.write.exit({ account: alice }), m, "CustodyLost");
    await m.write.executeDelegateUpdate({ account: bob });
    assert.equal(await m.read.delegate(), next);
    assert.equal(await m.read.alpha([alice.address]), 1000n);
    await m.write.exit({ account: alice });
    assert.equal(await stake.read.custody(), 0n);
  });

  test("lets anyone follow repeated delegate swaps at once so that operators can exit", async () => {
    const { m, stake, prices, alice, bob } = await helpers.loadFixture(fixture);
    const [first, second] = [word(999n), word(1000n)];
    await prices.write.prices([unit * unit, unit * unit, unit]);
    // Without shares nothing proves a swap, so an outsider cannot choose the delegate.
    await rejects(m.write.followDelegateSwap([first], { account: bob }), m, "CustodyIntact");
    await m.write.stake([1000n, 1n], { account: alice });
    await rejects(m.write.followDelegateSwap([first], { account: bob }), m, "CustodyIntact");
    await m.write.requestExit({ account: alice });
    await helpers.time.increase(7n * day);

    await stake.write.swapHotkey([first]);
    // Hotkeys that do not hold the operators' alpha are refused.
    for (const wrong of [zeroHash, word(727n), second]) {
      await rejects(m.write.followDelegateSwap([wrong], { account: bob }), m, "CustodyLost");
    }
    const tx = await m.write.followDelegateSwap([first], { account: bob });
    await viem.assertions.emitWithArgs(Promise.resolve(tx), m, "DelegateUpdated", [word(727n), first]);
    assert.equal(await m.read.alpha([alice.address]), 1000n);
    await m.write.stake([500n, 1n], { account: bob });
    assert.notEqual(await m.read.capacity([bob.address]), 0n);

    // A second swap before anyone exits is followed the same way, with no waiting.
    await stake.write.swapHotkey([second]);
    assert.equal(await m.read.capacity([bob.address]), 0n);
    await m.write.followDelegateSwap([second], { account: alice });
    await m.write.exit({ account: alice });
    assert.equal(await stake.read.custody(), 500n);
    assert.equal(await m.read.alpha([bob.address]), 500n);
  });

  test("does not follow a hotkey that holds only part of the expected alpha", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    await m.write.stake([1000n, 1n], { account: alice });
    await stake.write.swapHotkey([word(999n)]);
    await stake.write.setCustody([997n]);
    await rejects(m.write.followDelegateSwap([word(999n)], { account: bob }), m, "CustodyLost");
    await stake.write.setCustody([998n]);
    await m.write.followDelegateSwap([word(999n)], { account: bob });
    assert.equal(await m.read.delegate(), word(999n));
  });

  test("expires and cancels delegate updates", async () => {
    const { m } = await helpers.loadFixture(fixture);
    await rejects(m.write.cancelDelegateUpdate(), m, "NoScheduledUpdate");
    await m.write.scheduleDelegateUpdate([word(999n)]);
    await helpers.time.increase(8n * day);
    await rejects(m.write.executeDelegateUpdate(), m, "UpdateExpired");
    await m.write.cancelDelegateUpdate();
    assert.deepEqual(await m.read.pendingDelegateUpdate(), [zeroHash, 0n]);
  });

  test("keeps staking closed after a partial loss while allowing exits with an accepted minimum", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    for (const account of [alice, bob]) {
      await m.write.stake([1000n, 1n], { account });
      await m.write.requestExit({ account });
    }
    await helpers.time.increase(7n * day);
    await stake.write.setCustody([100n]);
    await rejects(m.write.exit({ account: alice }), m, "CustodyLost");
    await rejects(m.write.exitWithMinimum([51n], { account: alice }), m, "BelowMinimum");
    await m.write.exitWithMinimum([50n], { account: alice });
    assert.equal(await m.read.recordedCustody(), 1000n);
    await rejects(m.write.stake([1000n, 1n], { account: alice }), m, "CustodyLost");
    await m.write.exitWithMinimum([50n], { account: bob });
    await m.write.stake([1000n, 1n], { account: alice });
    assert.equal(await m.read.alpha([alice.address]), 1000n);
  });

  test("shares TAO from a dissolved subnet between unlocked operators and leaves fees alone", async () => {
    const { m, stake, alice, bob, treasury, freezer } = await helpers.loadFixture(fixture);
    await m.write.stake([3000n, 1n], { account: alice });
    await m.write.stake([1000n, 1n], { account: bob });
    await m.write.accrueProtocolFee({ value: unit });
    await helpers.setBalance(m.address, 401n * unit + 7n);
    await rejects(m.write.redeemTao([0n], { account: alice }), m, "ExitLocked");
    for (const account of [alice, bob]) await m.write.requestExit({ account });
    await helpers.time.increase(7n * day);
    await rejects(m.write.redeemTao([0n], { account: alice }), m, "CustodyIntact");
    await rejects(m.write.sweepSurplus(), m, "SharesOutstanding");
    await stake.write.setCustody([0n]);
    await m.write.freeze([bob.address, word(1n)], { account: freezer });
    await rejects(m.write.redeemTao([0n], { account: bob }), m, "ExitLocked");
    await m.write.resolve([bob.address, word(1n)]);
    await rejects(m.write.redeemTao([301n * unit], { account: alice }), m, "BelowMinimum");
    const first = await m.write.redeemTao([300n * unit], { account: alice });
    await viem.assertions.balancesHaveChanged(first, [{ address: alice.address, amount: 300n * unit }]);
    const second = await m.write.redeemTao([100n * unit], { account: bob });
    await viem.assertions.balancesHaveChanged(second, [{ address: bob.address, amount: 100n * unit }]);
    const claim = await m.write.claimProtocolFees();
    await viem.assertions.balancesHaveChanged(claim, [{ address: treasury.address, amount: unit }]);
    assert.equal(await m.read.totalShares(), 0n);
  });

  test("releases an unresolved freeze after 30 days and leaves time for a full exit", async () => {
    const { m, alice, bob, freezer } = await helpers.loadFixture(fixture);
    await m.write.stake([100n, 1n], { account: alice });
    await rejects(m.write.releaseExpiredFreeze([alice.address]), m, "InvalidPosition");
    await m.write.freeze([alice.address, word(1n)], { account: freezer });
    const expiry = await m.read.frozenAt([alice.address]) + 30n * day;
    await helpers.time.setNextBlockTimestamp(expiry - 1n);
    await rejects(m.write.releaseExpiredFreeze([alice.address], { account: bob }), m, "FreezeNotExpired");
    await helpers.time.setNextBlockTimestamp(expiry);
    await m.write.releaseExpiredFreeze([alice.address], { account: bob });
    // The release starts the exit, so the position cannot stay in service while it is immune.
    assert.equal(await m.read.unlockAt([alice.address]), expiry + 7n * day);
    await rejects(m.write.requestExit({ account: alice }), m, "InvalidPosition");
    await rejects(m.write.stake([100n, 1n], { account: alice }), m, "InvalidPosition");
    await helpers.time.increaseTo(await m.read.unlockAt([alice.address]));
    await rejects(m.write.freeze([alice.address, word(2n)], { account: freezer }), m, "FreezeBlocked");
    await m.write.exit({ account: alice });
    assert.equal(await m.read.shares([alice.address]), 0n);
    // A new position does not inherit the immunity.
    await m.write.stake([100n, 1n], { account: alice });
    await m.write.freeze([alice.address, word(2n)], { account: freezer });
  });

  test("keeps an exit that was already running when an expired freeze is released", async () => {
    const { m, alice, freezer } = await helpers.loadFixture(fixture);
    await m.write.stake([100n, 1n], { account: alice });
    await m.write.requestExit({ account: alice });
    const unlock = await m.read.unlockAt([alice.address]);
    await m.write.freeze([alice.address, word(1n)], { account: freezer });
    await helpers.time.increase(30n * day);
    await m.write.releaseExpiredFreeze([alice.address]);
    assert.equal(await m.read.unlockAt([alice.address]), unlock);
    await m.write.exit({ account: alice });
  });

  test("blocks new freezes until a longer running exit can finish after an expired freeze", async () => {
    const { m, alice, freezer } = await helpers.loadFixture(fixture);
    await m.write.stake([100n, 1n], { account: alice });
    await m.write.setExitDelay([90n * day]);
    await helpers.time.increase(day);
    await m.write.requestExit({ account: alice });
    const unlock = await m.read.unlockAt([alice.address]);
    // The exit keeps its 90 days, although the delay for new requests is now one hour.
    await m.write.setExitDelay([3600n]);
    await m.write.freeze([alice.address, word(1n)], { account: freezer });
    await helpers.time.increase(30n * day);
    await m.write.releaseExpiredFreeze([alice.address]);
    assert.equal(await m.read.freezeBlockedUntil([alice.address]), unlock + day);
    await helpers.time.increaseTo(unlock);
    await rejects(m.write.freeze([alice.address, word(2n)], { account: freezer }), m, "FreezeBlocked");
    await m.write.exit({ account: alice });
  });

  test("does not apply an exit delay increase made during a freeze to the released position", async () => {
    const { m, alice, bob, freezer } = await helpers.loadFixture(fixture);
    for (const account of [alice, bob]) {
      await m.write.stake([100n, 1n], { account });
      await m.write.freeze([account.address, word(BigInt(account.address))], { account: freezer });
    }
    await m.write.setExitDelay([365n * day]);
    await helpers.time.increase(30n * day);
    await m.write.releaseExpiredFreeze([alice.address]);
    assert.equal(await m.read.unlockAt([alice.address]), (await client.getBlock()).timestamp + 7n * day);
    // A decrease still benefits the operator.
    await m.write.setExitDelay([3600n]);
    await m.write.releaseExpiredFreeze([bob.address]);
    assert.equal(await m.read.unlockAt([bob.address]), (await client.getBlock()).timestamp + 3600n);
  });

  test("keeps staking closed after a lossy exit when virtual shares own part of the custody", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    await stake.write.setCustody([1000n]);
    for (const account of [alice, bob]) {
      await m.write.stake([1000n, 1n], { account });
      await m.write.requestExit({ account });
    }
    await helpers.time.increase(7n * day);
    await stake.write.setCustody([2500n]);
    await rejects(m.write.stake([1000n, 1n]), m, "CustodyLost");
    await m.write.exitWithMinimum([0n], { account: alice });
    await rejects(m.write.stake([1000n, 1n]), m, "CustodyLost");
    await rejects(m.write.exit({ account: bob }), m, "CustodyLost");
    await m.write.exitWithMinimum([0n], { account: bob });
    assert.equal(await m.read.recordedCustody(), 0n);
    await m.write.stake([1000n, 1n]);
  });

  test("moves all stake, including emissions, when a delegate update is executed", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    const next = word(999n);
    await m.write.stake([1000n, 1n], { account: alice });
    await m.write.scheduleDelegateUpdate([next]);
    await stake.write.setCustody([3000n]);
    // Alpha that an outsider placed under the new hotkey joins the pool.
    await stake.write.setOtherStake([next, 1000n]);
    await helpers.time.increase(day);
    await stake.write.configure([0n, true, false]);
    await rejects(m.write.executeDelegateUpdate({ account: bob }), m, "InvalidStakeTransfer");
    await stake.write.configure([0n, false, true]);
    await rejects(m.write.executeDelegateUpdate({ account: bob }), m, "InvalidStakeTransfer");
    assert.equal(await m.read.delegate(), word(727n));
    await stake.write.configure([0n, false, false]);
    await m.write.executeDelegateUpdate({ account: bob });
    assert.equal(await m.read.delegate(), next);
    assert.equal(await m.read.balance(), 4000n);
    assert.equal(await m.read.recordedCustody(), 4000n);
    await m.write.requestExit({ account: alice });
    await helpers.time.increase(7n * day);
    await m.write.exit({ account: alice });
    assert.equal(await stake.read.custody(), 3n); // The share of the virtual shares.
  });

  test("follows only the recorded successors of a swapped hotkey", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    const [middle, real, decoy] = [word(998n), word(999n), word(1000n)];
    await m.write.stake([1000n, 1n], { account: alice });
    await m.write.scheduleDelegateUpdate([real]);
    await stake.write.swapHotkey([real]);
    await stake.write.setSuccessor([word(727n), middle]);
    await stake.write.setSuccessor([middle, real]);
    await stake.write.setOtherStake([decoy, 5000n]);
    await rejects(m.write.followDelegateSwap([decoy], { account: bob }), m, "NotSuccessor");
    const hash = await m.write.followDelegateSwap([real], { account: bob });
    assert.equal(await m.read.delegate(), real);
    // An update to the hotkey that already holds the stake has nothing left to move.
    await viem.assertions.emitWithArgs(Promise.resolve(hash), m, "DelegateUpdateCancelled", [real]);
    await helpers.time.increase(day);
    await rejects(m.write.executeDelegateUpdate({ account: bob }), m, "NoScheduledUpdate");
    // A cycle in the records must not run forever.
    await stake.write.swapHotkey([middle]);
    await stake.write.setOtherStake([decoy, 5000n]);
    await stake.write.setSuccessor([real, real]);
    await rejects(m.write.followDelegateSwap([decoy], { account: bob }), m, "NotSuccessor");
  });

  test("does not let the delegate's owner veto a scheduled change by swapping the hotkey", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    const [swapped, again, next] = [word(998n), word(997n), word(999n)];
    await m.write.stake([1000n, 1n], { account: alice });
    await m.write.scheduleDelegateUpdate([next]);
    const pending = await m.read.pendingDelegateUpdate();
    // One swap during the notice period, and another one right before the change.
    await stake.write.swapHotkey([swapped]);
    await stake.write.setSuccessor([word(727n), swapped]);
    await m.write.followDelegateSwap([swapped], { account: bob });
    assert.deepEqual(await m.read.pendingDelegateUpdate(), pending);
    await helpers.time.increase(day);
    await stake.write.swapHotkey([again]);
    await stake.write.setSuccessor([swapped, again]);
    await rejects(m.write.executeDelegateUpdate({ account: bob }), m, "CustodyLost");
    await m.write.followDelegateSwap([again], { account: bob });
    await m.write.executeDelegateUpdate({ account: bob });
    assert.equal(await m.read.delegate(), next);
    assert.equal(await m.read.balance(), 1000n);
    assert.deepEqual(await m.read.pendingDelegateUpdate(), [zeroHash, 0n]);
  });

  test("lets an admin follow at once when the swap records were overwritten or broken", async () => {
    const { m, stake, freezer, alice, bob } = await helpers.loadFixture(fixture);
    const [real, other, empty] = [word(998n), word(997n), word(996n)];
    await m.write.stake([1000n, 1n], { account: alice });
    await rejects(m.write.followDelegateSwap([real]), m, "CustodyIntact");
    await stake.write.swapHotkey([real]);
    const snapshot = await helpers.takeSnapshot();
    // The old hotkey was registered and swapped again, or a hotkey in the middle of the line was registered again.
    for (const successor of [other, empty]) {
      await stake.write.setSuccessor([word(727n), successor]);
      for (const account of [bob, freezer]) {
        await rejects(m.write.followDelegateSwap([real], { account }), m, "NotSuccessor");
      }
      await rejects(m.write.followDelegateSwap([empty]), m, "CustodyLost");
      await m.write.followDelegateSwap([real]);
      assert.equal(await m.read.delegate(), real);
      assert.equal(await m.read.balance(), 1000n);
      await snapshot.restore();
    }
  });

  test("does not mistake a later subnet with the same netuid for the staked one", async () => {
    const { m, stake, subnet, prices, alice, bob } = await helpers.loadFixture(fixture);
    await prices.write.prices([unit * unit, unit * unit, unit]);
    await m.write.stake([1000n, 1n], { account: alice });
    await m.write.requestExit({ account: alice });
    await m.write.stake([1000n, 1n], { account: bob });
    await helpers.time.increase(7n * day);
    await helpers.setBalance(m.address, 100n * unit);
    await rejects(m.write.redeemTao([0n], { account: alice }), m, "CustodyIntact");
    await rejects(m.write.startWindDown({ account: alice }), m, "AccessControlUnauthorizedAccount");
    // The new subnet's alpha, which an outsider sent here, matches the expected amount. No registration counts too.
    for (const registration of [0n, 200n]) {
      await subnet.write.setRegistration([registration]);
      assert.equal(await m.read.capacity([bob.address]), 0n);
      await rejects(m.write.stake([1000n, 1n], { account: bob }), m, "StakingDisabled");
      await rejects(m.write.exit({ account: alice }), m, "CustodyLost");
      await rejects(m.write.followDelegateSwap([word(999n)], { account: bob }), m, "StakingDisabled");
    }
    const tx = await m.write.redeemTao([50n * unit], { account: alice });
    await viem.assertions.balancesHaveChanged(tx, [{ address: alice.address, amount: 50n * unit }]);
    await m.write.startWindDown({ account: alice });
    await rejects(m.write.startWindDown(), m, "AlreadyWindingDown");
    assert.equal(await stake.read.custody(), 2000n);
  });

  test("counts time before a resolve towards the maximum freeze", async () => {
    const { m, alice, freezer } = await helpers.loadFixture(fixture);
    const freeze = (id: bigint) => m.write.freeze([alice.address, word(id)], { account: freezer });
    await m.write.stake([100n, 1n], { account: alice });
    await freeze(1n);
    await helpers.time.increase(20n * day);
    await m.write.resolve([alice.address, word(1n)]);
    await freeze(2n);
    await helpers.time.increase(9n * day);
    await rejects(m.write.releaseExpiredFreeze([alice.address]), m, "FreezeNotExpired");
    await m.write.resolve([alice.address, word(2n)]);
    // After 30 days in service, a new case gets the full period again.
    await helpers.time.increase(30n * day);
    await freeze(3n);
    assert.equal(await m.read.frozenAt([alice.address]), (await client.getBlock()).timestamp);
    await helpers.time.increase(29n * day);
    await m.write.resolve([alice.address, word(3n)]);
    await freeze(4n);
    await helpers.time.increase(day);
    await m.write.releaseExpiredFreeze([alice.address]);
    assert.notEqual(await m.read.unlockAt([alice.address]), 0n);
  });

  test("rejects deployment for a subnet that does not exist", async () => {
    const { m, admin, treasury, subnet } = await helpers.loadFixture(fixture);
    const implementation = await viem.deployContract("ConfluxiaRelayerManager");
    await subnet.write.setRegistration([0n]);
    const data = await encodeManagerDeployment(implementation.address, [admin.address, treasury.address, 727, word(727n), zeroAddress]);
    await rejects(client.call({ account: admin, data }), m, "SubnetNotFound");
  });

  test("records emissions so that a swap cannot be followed to a hotkey without them", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    const [real, decoy] = [word(999n), word(1000n)];
    await stake.write.setCustody([5n]);
    await m.write.syncCustody();
    assert.equal(await m.read.recordedCustody(), 0n);
    await stake.write.setCustody([0n]);
    await m.write.stake([1000n, 1n], { account: alice });
    await stake.write.setCustody([3000n]);
    await m.write.syncCustody({ account: bob });
    assert.equal(await m.read.recordedCustody(), 3000n);
    // Rounding within the tolerance must not lower the expectation.
    await stake.write.setCustody([2998n]);
    await m.write.syncCustody();
    assert.equal(await m.read.recordedCustody(), 3000n);
    await stake.write.swapHotkey([real]);
    await stake.write.setOtherStake([decoy, 1000n]);
    await rejects(m.write.syncCustody(), m, "CustodyLost");
    await rejects(m.write.followDelegateSwap([decoy], { account: bob }), m, "CustodyLost");
    await m.write.followDelegateSwap([real], { account: bob });
    assert.equal(await m.read.alpha([alice.address]), 2996n);
  });

  test("redeems TAO after a wind-down even if new alpha reaches the manager", async () => {
    const { m, stake, prices, alice, bob } = await helpers.loadFixture(fixture);
    await prices.write.prices([unit * unit, unit * unit, unit]);
    for (const account of [alice, bob]) {
      await m.write.stake([1000n, 1n], { account });
      await m.write.requestExit({ account });
    }
    await helpers.time.increase(7n * day);
    await rejects(m.write.startWindDown({ account: bob }), m, "AccessControlUnauthorizedAccount");
    // The subnet dissolves, then a new one with the same netuid sends its alpha here.
    await helpers.setBalance(m.address, 200n * unit);
    await stake.write.setCustody([5000n]);
    await rejects(m.write.redeemTao([100n * unit], { account: alice }), m, "CustodyIntact");
    await m.write.startWindDown();
    await rejects(m.write.startWindDown(), m, "AlreadyWindingDown");
    await rejects(m.write.stake([10n ** 6n, 1n], { account: bob }), m, "StakingDisabled");
    for (const account of [alice, bob]) {
      const tx = await m.write.redeemTao([100n * unit], { account });
      await viem.assertions.balancesHaveChanged(tx, [{ address: account.address, amount: 100n * unit }]);
    }
    assert.equal(await m.read.totalShares(), 0n);
    assert.equal(await m.read.windingDown(), true);
  });

  test("keeps TAO from a dissolved subnet away from later deposits", async () => {
    const { m, stake, alice, bob, treasury } = await helpers.loadFixture(fixture);
    const claim = (account: typeof alice) => m.read.claimableTao([account.address]);
    await m.write.stake([1000n, 1n], { account: alice });
    await helpers.setBalance(m.address, 100n * unit);
    // Alpha of a new subnet with the same netuid looks like intact custody, so staking is open.
    await m.write.stake([99_000n, 1n], { account: bob });
    assert.deepEqual([await claim(alice), await claim(bob)], [100n * unit, 0n]);
    // TAO that arrives later is shared between both, and a top-up does not change earlier claims.
    await helpers.setBalance(m.address, 200n * unit);
    await m.write.stake([100_000n, 1n], { account: alice });
    assert.deepEqual([await claim(alice), await claim(bob)], [101n * unit, 99n * unit]);
    for (const account of [alice, bob]) await m.write.requestExit({ account });
    await helpers.time.increase(7n * day);
    await m.write.startWindDown();
    await rejects(m.write.redeemTao([99n * unit + 1n], { account: bob }), m, "BelowMinimum");
    const first = await m.write.redeemTao([0n], { account: bob });
    await viem.assertions.balancesHaveChanged(first, [{ address: bob.address, amount: 99n * unit }]);
    const second = await m.write.redeemTao([0n], { account: alice });
    await viem.assertions.balancesHaveChanged(second, [{ address: alice.address, amount: 101n * unit }]);
    assert.equal(await m.read.surplusTao(), 0n);
    await helpers.setBalance(m.address, 5n * unit);
    const swept = await m.write.sweepSurplus();
    await viem.assertions.balancesHaveChanged(swept, [{ address: treasury.address, amount: 5n * unit }]);
  });

  test("leaves the TAO claim of an alpha exit to the others, and earlier surplus to the treasury", async () => {
    const { m, stake, alice, bob } = await helpers.loadFixture(fixture);
    await helpers.setBalance(m.address, 7n * unit);
    for (const account of [alice, bob]) {
      await m.write.stake([1000n, 1n], { account });
      await m.write.requestExit({ account });
    }
    assert.equal(await m.read.claimableTao([alice.address]), 0n);
    await helpers.setBalance(m.address, 107n * unit);
    await helpers.time.increase(7n * day);
    assert.equal(await m.read.claimableTao([alice.address]), 50n * unit);
    await m.write.exit({ account: alice });
    assert.equal(await m.read.claimableTao([alice.address]), 0n);
    assert.equal(await m.read.claimableTao([bob.address]), 100n * unit);
    await stake.write.setCustody([0n]);
    await m.write.redeemTao([100n * unit], { account: bob });
    assert.equal(await m.read.surplusTao(), 7n * unit);
    await m.write.sweepSurplus();
    // A position opened after the sweep is credited normally.
    await m.write.stake([1000n, 1n], { account: alice });
    await helpers.setBalance(m.address, 3n * unit);
    assert.equal(await m.read.claimableTao([alice.address]), 3n * unit);
  });

  test("winding down removes capacity but leaves exits open", async () => {
    const { m, prices, alice } = await helpers.loadFixture(fixture);
    await prices.write.prices([unit * unit, unit * unit, unit]);
    await m.write.stake([unit, 1n], { account: alice });
    assert.notEqual(await m.read.capacity([alice.address]), 0n);
    await m.write.startWindDown();
    assert.equal(await m.read.capacity([alice.address]), 0n);
    await m.write.requestExit({ account: alice });
    await helpers.time.increase(7n * day);
    await m.write.exit({ account: alice });
    assert.equal(await m.read.totalShares(), 0n);
  });

  test("requires the operator's approval for the staked amount", async () => {
    const { m, stake, alice } = await helpers.loadFixture(fixture);
    await stake.write.requireAllowance();
    await rejects(m.write.stake([100n, 1n], { account: alice }), m, "InvalidStakeTransfer");
    await stake.write.approve([m.address, 727n, 100n], { account: alice });
    await m.write.stake([100n, 1n], { account: alice });
    await rejects(m.write.stake([1n, 0n], { account: alice }), m, "InvalidStakeTransfer");
  });

  test("keeps shares, claims and custody consistent through random operation sequences", async () => {
    for (let seed = 1; seed <= 5; seed++) {
      const { m, stake, alice, bob, treasury } = await helpers.loadFixture(fixture);
      const accounts = [alice, bob, treasury];
      const paidIn = new Map(accounts.map(a => [a.address, 0n]));
      let state = seed;
      const random = (n: number) => (state = (state * 48271) % 2147483647) % n;
      for (let step = 0; step < 40; step++) {
        const account = accounts[random(3)];
        const context = `seed ${seed}, step ${step}`;
        const [held, unlock] = [await m.read.shares([account.address]), await m.read.unlockAt([account.address])];
        const action = random(4);
        if (action === 0 && unlock === 0n) {
          const amount = BigInt(1_000 + random(1_000_000));
          await stake.write.setExtra([BigInt(random(3))]);
          await m.write.stake([amount, 1n], { account });
          paidIn.set(account.address, paidIn.get(account.address)! + amount);
        } else if (action === 1) {
          if (await m.read.totalShares() > 0n) {
            await stake.write.setCustody([(await stake.read.custody() as bigint) + BigInt(random(10_000))]);
          }
        } else if (action === 2 && held > 0n && unlock === 0n) {
          await m.write.requestExit({ account });
        } else if (action === 3 && unlock > 0n) {
          await helpers.time.increase(7n * day);
          await stake.write.setExitDust([BigInt(random(3))]);
          const before = await stake.read.custody() as bigint;
          await m.write.exit({ account });
          const received = before - (await stake.read.custody() as bigint);
          // Without losses, an operator gets back the deposit apart from rounding of a few rao per operation.
          assert.ok(received + 100n >= paidIn.get(account.address)!, context);
          paidIn.set(account.address, 0n);
        }
        // TAO can arrive at any time, including while no shares exist.
        if (random(3) === 0) {
          await helpers.setBalance(m.address, await client.getBalance({ address: m.address }) + BigInt(random(10 ** 9)) * unit + 7n);
        }
        const tao = await Promise.all(accounts.map(a => m.read.claimableTao([a.address])));
        assert.ok(tao.reduce((a, b) => a + b) <= await m.read.surplusTao(), context);
        const custody = await stake.read.custody() as bigint;
        const units = await Promise.all(accounts.map(a => m.read.shares([a.address])));
        const claims = await Promise.all(accounts.map(a => m.read.alpha([a.address])));
        assert.equal(units.reduce((a, b) => a + b), await m.read.totalShares(), context);
        assert.ok(claims.reduce((a, b) => a + b) <= custody, context);
        assert.ok(await m.read.recordedCustody() <= custody, context);
      }
      // After a wind-down every position can redeem at least the TAO quoted before the others left.
      await m.write.startWindDown();
      const quotes = await Promise.all(accounts.map(a => m.read.claimableTao([a.address])));
      for (const account of accounts) {
        if (await m.read.shares([account.address]) > 0n && await m.read.unlockAt([account.address]) === 0n) {
          await m.write.requestExit({ account });
        }
      }
      await helpers.time.increase(7n * day);
      for (const [index, account] of accounts.entries()) {
        if (quotes[index] < unit) continue;
        await m.write.redeemTao([quotes[index] - quotes[index] % unit], { account });
      }
    }
  });
});
