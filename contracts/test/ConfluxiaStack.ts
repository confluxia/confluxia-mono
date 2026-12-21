import assert from "node:assert/strict";
import { test } from "node:test";
import { network } from "hardhat";
import { encodeAbiParameters, getAddress, parseEther, toHex, zeroHash } from "viem";
import { buildConfluxiaStack, poolDenominationsTao } from "../ignition/modules/ConfluxiaStack.js";
import { installSubnet } from "./helpers/deploy-manager.js";
import { commitment, proofWords, publicInputs } from "../scripts/known-proof.js";

test("a fresh deployment wires every pool to one role-managed manager", async () => {
  const { viem, ignition } = await network.create("default");
  const [admin, treasury, freezer] = await viem.getWalletClients();
  const delegate = toHex(727, { size: 32 });
  await installSubnet(viem);
  const stack = await ignition.deploy(buildConfluxiaStack("LocalStack"), {
    parameters: { LocalStack: { admin: admin.account.address, treasury: treasury.account.address, netuid: 727, delegate, freezer: freezer.account.address, upgradeDelay: 0 } },
  });
  const manager = stack.feeManager;
  assert.equal(await manager.read.NETUID(), 727);
  assert.equal(await manager.read.delegate(), delegate);
  assert.equal(await manager.read.feeTreasury(), getAddress(treasury.account.address));
  assert.ok(await manager.read.hasRole([zeroHash, admin.account.address]));
  assert.ok(await manager.read.hasRole([await manager.read.FREEZER_ROLE(), freezer.account.address]));
  for (const denomination of poolDenominationsTao) {
    const pool = stack[denomination];
    assert.equal(await pool.read.feeManager(), getAddress(manager.address));
    assert.equal(await pool.read.denomination(), parseEther(denomination));
  }
});

test("deposits and withdraws with the real hasher, verifier and fee manager", async () => {
  const { viem, ignition } = await network.create("default");
  const [admin, recipient, relayer, treasury] = await viem.getWalletClients();
  await installSubnet(viem);
  const stack = await ignition.deploy(buildConfluxiaStack("EndToEnd"), {
    parameters: { EndToEnd: {
      admin: admin.account.address, treasury: treasury.account.address, netuid: 727, delegate: toHex(727, { size: 32 }), freezer: relayer.account.address, upgradeDelay: 0,
    } },
  });
  const pool = stack["1"];
  const denomination = parseEther("1");
  await pool.write.deposit([commitment], { value: denomination });
  const [root, nullifier, to, paidRelayer, fee, refund] = publicInputs;
  assert.equal(await pool.read.getLastRoot(), toHex(root, { size: 32 }));
  const proof = encodeAbiParameters([{ type: "uint256[8]" }], [proofWords]);
  const recipientAddress = toHex(to, { size: 20 });
  const relayerAddress = toHex(paidRelayer, { size: 20 });
  assert.equal(getAddress(recipientAddress), getAddress(recipient.account.address));
  const args = [proof, toHex(root, { size: 32 }), toHex(nullifier, { size: 32 }), recipientAddress, relayerAddress, fee, refund] as const;
  await viem.assertions.revertWith(
    pool.write.withdraw([args[0], args[1], args[2], relayerAddress, relayerAddress, fee, refund]), "Invalid withdraw proof");
  const hash = await pool.write.withdraw(args);
  await viem.assertions.balancesHaveChanged(hash, [
    { address: pool.address, amount: -denomination },
    { address: recipientAddress, amount: denomination - fee },
    { address: relayerAddress, amount: fee },
  ]);
  await viem.assertions.revertWith(pool.write.withdraw(args), "The note has been already spent");
});
