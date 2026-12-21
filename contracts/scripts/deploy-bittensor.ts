import { createInterface } from "node:readline/promises";
import { artifacts, globalOptions, network } from "hardhat";
import { encodeAbiParameters, getAddress, isAddress, parseEther, zeroAddress, zeroHash } from "viem";

import { buildConfluxiaStack, poolDenominationsTao } from "../ignition/modules/ConfluxiaStack.js";
import { paceBittensorRpc } from "./bittensor-rpc.js";
import { proofWords, publicInputs } from "./known-proof.js";
import { readUpgradeState, recordImplementation, recordsPath } from "./manager-upgrades.js";

const networkName = globalOptions.network;
if (networkName !== "bittensorTestnet" && networkName !== "bittensorMainnet") {
  throw new Error("Select bittensorTestnet or bittensorMainnet for this deployment");
}
const isTestnet = networkName === "bittensorTestnet";
const chainId = isTestnet ? 945 : 964;
const moduleId = isTestnet ? "ConfluxiaTestnet" : "ConfluxiaMainnet";
const envPrefix = isTestnet ? "CONFLUXIA_TESTNET" : "CONFLUXIA_MAINNET";

const treasuryKey = `${envPrefix}_TREASURY`;
const treasuryInput = process.env[treasuryKey]?.trim();
if (!treasuryInput || !isAddress(treasuryInput) || treasuryInput === zeroAddress) {
  throw new Error(`Set ${treasuryKey} in .env to a nonzero EVM address`);
}
const treasury = getAddress(treasuryInput);
const adminKey = `${envPrefix}_ADMIN`;
const adminInput = process.env[adminKey]?.trim();
if (adminInput ? !isAddress(adminInput) || adminInput === zeroAddress : !isTestnet) {
  throw new Error(`Set ${adminKey} in .env to the ${isTestnet ? "admin" : "multisig"} address`);
}
const netuidKey = `${envPrefix}_NETUID`;
const delegateKey = `${envPrefix}_DELEGATE`;
const freezerKey = `${envPrefix}_FREEZER`;
const netuidInput = process.env[netuidKey]?.trim();
const delegateInput = process.env[delegateKey]?.trim();
if (Boolean(netuidInput) !== Boolean(delegateInput)) {
  throw new Error(`Set both ${netuidKey} and ${delegateKey}, or leave both blank for a fee-only manager`);
}
if (isTestnet && !netuidInput) {
  throw new Error(`Set ${netuidKey} and ${delegateKey} in .env for the testnet stack`);
}
const netuid = netuidInput ? Number(netuidInput) : 0;
if (netuidInput && (!/^[0-9]+$/.test(netuidInput) || netuid < 1 || netuid > 65_535)) {
  throw new Error(`${netuidKey} must be a subnet number from 1 to 65535`);
}
const delegate = delegateInput || zeroHash;
if (!/^0x[0-9a-fA-F]{64}$/.test(delegate) || (netuid !== 0 && BigInt(delegate) === 0n)) {
  throw new Error(`${delegateKey} must be the subnet's public hotkey (0x plus 64 hex digits)`);
}
const freezerInput = process.env[freezerKey]?.trim();
if (freezerInput && !isAddress(freezerInput)) {
  throw new Error(`${freezerKey} must be an EVM address or blank`);
}
const freezer = freezerInput ? getAddress(freezerInput) : zeroAddress;
const upgradeDelayKey = `${envPrefix}_UPGRADE_DELAY`;
// Eight days let an operator leave with the initial seven-day exit delay before an upgrade applies.
const upgradeDelayInput = process.env[upgradeDelayKey]?.trim() || (isTestnet ? "0" : "691200");
const upgradeDelay = Number(upgradeDelayInput);
if (!/^[0-9]+$/.test(upgradeDelayInput) || upgradeDelay > 30 * 86_400 || (!isTestnet && upgradeDelay < 86_400)) {
  throw new Error(`${upgradeDelayKey} must be ${isTestnet ? 0 : 86_400} to ${30 * 86_400} seconds`);
}

paceBittensorRpc(networkName);
const { ignition, viem } = await network.create(networkName);
const client = await viem.getPublicClient();
if (await client.getChainId() !== chainId) {
  throw new Error(`The ${networkName} RPC must report chain ID ${chainId}`);
}

const [deployer] = await viem.getWalletClients();
const deployerAddress = getAddress(deployer.account.address);
const admin = adminInput ? getAddress(adminInput) : deployerAddress;
if (admin === freezer) {
  throw new Error(`${freezerKey} must differ from the admin`);
}

if (!isTestnet) {
  if (!await client.getCode({ address: admin })) {
    throw new Error(`${adminKey} must be a deployed multisig contract`);
  }
  if (!process.stdin.isTTY) throw new Error("Run the mainnet deployment from an interactive terminal");
  console.log({ network: networkName, deployer: deployerAddress, admin, treasury, netuid, delegate, freezer, upgradeDelay, pools: poolDenominationsTao });
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question("Type 'deploy mainnet' to continue: ");
  prompt.close();
  if (answer.trim() !== "deploy mainnet") throw new Error("Mainnet deployment cancelled");
}

const deploymentModule = buildConfluxiaStack(moduleId);
const { verifier, hasher, feeManager, managerImplementation, timelock, ...pools } = await ignition.deploy(deploymentModule, {
  config: { blockPollingInterval: 12_000 },
  parameters: { [moduleId]: { admin, treasury, netuid, delegate, freezer, upgradeDelay } },
  displayUi: true,
});
// Record the layout first, so that a failed check below cannot leave a proxy that the upgrade script refuses.
await recordImplementation(artifacts, recordsPath(chainId), managerImplementation.address);

const pool = pools[poolDenominationsTao[0]];
const emptyLeaf = await pool.read.zeros([0n]);
const hashedEmptyLeaf = await pool.read.hashLeftRight([hasher.address, emptyLeaf, emptyLeaf]);
if (hashedEmptyLeaf !== await pool.read.zeros([1n])) {
  throw new Error("The deployed MiMC hasher does not match the pool's empty nodes");
}

const proof = encodeAbiParameters([{ type: "uint256[8]" }], [proofWords]);
if (!await verifier.read.verifyProof([proof, publicInputs])) {
  throw new Error("The deployed verifier rejected a valid proof");
}
const tampered: typeof publicInputs = [...publicInputs];
tampered[2] += 1n;
if (await verifier.read.verifyProof([proof, tampered])) {
  throw new Error("The deployed verifier accepted a proof for a different recipient");
}

// A resumed deployment can find roles and settings that were changed on purpose. Review any mismatch.
if (!await feeManager.read.hasRole([zeroHash, admin]) || await feeManager.read.getRoleMemberCount([zeroHash]) !== 1n) {
  throw new Error("Unexpected admins on the fee manager");
}
const freezerRole = await feeManager.read.FREEZER_ROLE();
const freezerCount = await feeManager.read.getRoleMemberCount([freezerRole]);
if (freezer === zeroAddress ? freezerCount !== 0n
  : freezerCount !== 1n || !await feeManager.read.hasRole([freezerRole, freezer])) {
  throw new Error("Unexpected freezers on the fee manager");
}
if (getAddress(await feeManager.read.feeTreasury()) !== treasury) throw new Error("Unexpected fee treasury");
if ((await feeManager.read.delegate()).toLowerCase() !== delegate.toLowerCase()) throw new Error("Unexpected delegate");

if (await feeManager.read.NETUID() !== netuid) throw new Error("Unexpected netuid on the fee manager");

const upgradeState = await readUpgradeState(client, feeManager.address);
if (upgradeState.implementation !== getAddress(managerImplementation.address) ||
    upgradeState.timelock !== getAddress(timelock.address)) {
  throw new Error("Unexpected implementation or upgrade owner on the fee manager proxy");
}
for (const role of [await timelock.read.PROPOSER_ROLE(), await timelock.read.CANCELLER_ROLE(), await timelock.read.EXECUTOR_ROLE()]) {
  if (!await timelock.read.hasRole([role, admin])) throw new Error("The admin cannot manage upgrades");
}
if (await timelock.read.getMinDelay() !== BigInt(upgradeDelay)) throw new Error("Unexpected upgrade delay");

const poolAddresses = await Promise.all(poolDenominationsTao.map(async (denominationTao) => {
  const denominationPool = pools[denominationTao];
  if (await denominationPool.read.denomination() !== parseEther(denominationTao)) {
    throw new Error(`Unexpected denomination at pool ${denominationPool.address}`);
  }
  if (getAddress(await denominationPool.read.feeManager()) !== getAddress(feeManager.address)) {
    throw new Error(`Unexpected fee manager at pool ${denominationPool.address}`);
  }
  if (getAddress(await denominationPool.read.verifier()) !== getAddress(verifier.address) ||
      getAddress(await denominationPool.read.hasher()) !== getAddress(hasher.address)) {
    throw new Error(`Unexpected verifier or hasher at pool ${denominationPool.address}`);
  }
  return { denominationTao, address: denominationPool.address };
}));

console.log({
  network: networkName,
  chainId,
  netuid,
  admin,
  verifier: verifier.address,
  hasher: hasher.address,
  feeManager: feeManager.address,
  managerImplementation: managerImplementation.address,
  upgradeTimelock: timelock.address,
  upgradeDelay,
  pools: poolAddresses,
});
