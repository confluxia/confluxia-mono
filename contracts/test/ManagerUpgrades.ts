import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { artifacts, network } from "hardhat";
import { encodeFunctionData, getAddress, pad, parseEther, toHex, zeroHash } from "viem";

import { buildConfluxiaStack } from "../ignition/modules/ConfluxiaStack.js";
import { installSubnet } from "./helpers/deploy-manager.js";
import { describeImplementation, layoutErrors, readUpgradeState, recordImplementation, upgradeManager } from "../scripts/manager-upgrades.js";

const directory = mkdtempSync(join(tmpdir(), "confluxia-upgrades-"));
after(() => rmSync(directory, { recursive: true }));
let deployments = 0;
const day = 86_400;

async function setup(upgradeDelay: number) {
  const { viem, ignition, networkHelpers } = await network.create("default");
  const [admin, treasury, freezer, operator] = await viem.getWalletClients();
  const { deployedBytecode } = await artifacts.readArtifact("RelayPrecompiles");
  for (const address of ["0x805", "0x808", "0x80c"] as const) {
    await networkHelpers.setCode(pad(address, { size: 20 }), deployedBytecode);
  }
  await installSubnet(viem);
  const stack = await ignition.deploy(buildConfluxiaStack("Upgrades"), { parameters: { Upgrades: {
    admin: admin.account.address, treasury: treasury.account.address, netuid: 727, delegate: toHex(727, { size: 32 }),
    freezer: freezer.account.address, upgradeDelay,
  } } });
  const client = await viem.getPublicClient();
  const path = join(directory, `${deployments++}.json`);
  await recordImplementation(artifacts, path, stack.managerImplementation.address);
  const messages: string[] = [];
  const upgrade = (name: string, operation = "apply", wallet = admin) => upgradeManager({
    client, wallet, artifacts, proxy: stack.feeManager.address, path, operation, name, log: (message) => messages.push(message),
  });
  return { viem, networkHelpers, client, stack, manager: stack.feeManager, admin, treasury, operator, upgrade, messages };
}

describe("manager upgrades", () => {
  test("upgrades in place and keeps the address, positions, fees, roles and pools", async () => {
    const { viem, stack, manager, admin, treasury, operator, upgrade } = await setup(0);
    await manager.write.stake([1_000_000n, 1n], { account: operator.account });
    await manager.write.accrueProtocolFee({ value: parseEther("1") });
    await manager.write.setExitDelay([3_600n]);
    assert.equal(await upgrade("ConfluxiaRelayerManager"), "current");

    assert.equal(await upgrade("ManagerV2Mock"), "upgraded");
    const v2 = await viem.getContractAt("ManagerV2Mock", manager.address);
    assert.equal(await v2.read.mockAdded(), 42n);
    assert.equal(await v2.read.alpha([operator.account.address]), 1_000_000n);
    assert.equal(await v2.read.accruedProtocolFees(), parseEther("1"));
    assert.equal(await v2.read.exitDelay(), 3_600n);
    assert.equal(await v2.read.NETUID(), 727);
    assert.ok(await v2.read.hasRole([zeroHash, admin.account.address]));
    assert.equal(await stack["1"].read.feeManager(), getAddress(manager.address));
    await viem.assertions.revertWithCustomError(v2.write.migrate(), v2, "InvalidInitialization");
    const claim = await v2.write.claimProtocolFees();
    await viem.assertions.balancesHaveChanged(claim, [{ address: treasury.account.address, amount: parseEther("1") }]);

    // An earlier version can be restored, unless that drops variables.
    await assert.rejects(upgrade("ConfluxiaRelayerManager"), /mockAdded was removed/);
    assert.equal(await upgrade("ManagerV2Mock"), "current");
  });

  test("cannot be initialized again, nor the implementation itself", async () => {
    const { viem, stack, manager, admin, treasury } = await setup(0);
    const args = [admin.account.address, treasury.account.address, 727, toHex(727, { size: 32 }), treasury.account.address] as const;
    for (const contract of [manager, stack.managerImplementation]) {
      await viem.assertions.revertWithCustomError(contract.write.initialize(args), contract, "InvalidInitialization");
    }
    assert.equal(await manager.read.exitDelay(), BigInt(7 * day));
  });

  test("waits for the delay, resumes, and rejects direct upgrades", async () => {
    const { viem, networkHelpers, client, stack, manager, admin, operator, upgrade, messages } = await setup(8 * day);
    const { implementation, proxyAdmin } = await readUpgradeState(client, manager.address);
    const direct = await viem.getContractAt("ProxyAdmin", proxyAdmin);
    await viem.assertions.revertWithCustomError(
      direct.write.upgradeAndCall([manager.address, implementation, "0x"]), direct, "OwnableUnauthorizedAccount");

    // A signer without the role deploys the code and prints the transaction for the multisig.
    assert.equal(await upgrade("ConfluxiaRelayerManager", "status"), "none");
    assert.equal(await upgrade("ManagerV2Mock", "apply", operator), "unsigned");
    const schedule = messages.at(-1)!.match(/data: (0x[0-9a-f]+)/)![1] as `0x${string}`;
    await admin.sendTransaction({ to: stack.timelock.address, data: schedule });

    assert.equal(await upgrade("ManagerV2Mock"), "pending");
    assert.equal(await upgrade("ManagerV2Mock", "status"), "pending");
    await assert.rejects(upgrade("ManagerV3Mock"), /scheduled upgrade uses other code/);
    await networkHelpers.time.increase(8 * day - 60);
    assert.equal(await upgrade("ManagerV2Mock"), "pending");
    await networkHelpers.time.increase(60);
    assert.equal(await upgrade("ManagerV2Mock", "apply", operator), "unsigned");
    assert.equal((await readUpgradeState(client, manager.address)).implementation, implementation);
    assert.equal(await upgrade("ManagerV2Mock"), "upgraded");
  });

  test("cancels an upgrade and can schedule it again", async () => {
    const { networkHelpers, upgrade } = await setup(day);
    assert.equal(await upgrade("ManagerV2Mock", "cancel"), "none");
    assert.equal(await upgrade("ManagerV2Mock"), "pending");
    assert.equal(await upgrade("ManagerV2Mock", "cancel"), "cancelled");
    assert.equal(await upgrade("ManagerV2Mock", "status"), "none");
    assert.equal(await upgrade("ManagerV2Mock"), "pending");
    await networkHelpers.time.increase(day);
    assert.equal(await upgrade("ManagerV2Mock"), "upgraded");
  });

  test("refuses incompatible storage and a repeated migration before scheduling", async () => {
    const { client, manager, upgrade } = await setup(0);
    const { implementation } = await readUpgradeState(client, manager.address);
    await assert.rejects(upgrade("ManagerBadLayoutMock"), /would corrupt storage/);
    assert.equal((await readUpgradeState(client, manager.address)).implementation, implementation);
    assert.equal(await upgrade("ManagerV2Mock"), "upgraded");
    // V3 still contains migrate() for version 2, which has already run.
    await assert.rejects(upgrade("ManagerV3Mock"));
    assert.equal(await upgrade("ManagerV2Mock", "status"), "none");
  });

  test("detects changes to names, types, order and struct members", async () => {
    const { layout } = await describeImplementation(artifacts, "ConfluxiaRelayerManager");
    assert.deepEqual(layoutErrors(layout, layout), []);
    const change = (edit: (copy: typeof layout) => void) => {
      const copy = structuredClone(layout);
      edit(copy);
      return layoutErrors(layout, copy).length;
    };
    assert.equal(change((copy) => { copy[0].label = "renamed"; }), 1);
    assert.equal(change((copy) => { copy.pop(); }), 1);
    assert.equal(change((copy) => { [copy[0], copy[1]] = [copy[1], copy[0]]; }), 2);
    const update = layout.findIndex((entry) => entry.label === "pendingDelegateUpdate");
    assert.equal(change((copy) => { copy[update].type.members![1].type.label = "uint128"; }), 1);
    assert.equal(change((copy) => { copy.push({ ...copy[0], label: "added", slot: "99" }); }), 0);
  });
});
