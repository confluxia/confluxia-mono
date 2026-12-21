import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config } from "hardhat";
import type { ArtifactManager } from "hardhat/types/artifacts";
import {
  encodeFunctionData, getAddress, keccak256, parseAbi, slice, toHex, zeroAddress, zeroHash,
  type Address, type Hex, type PublicClient, type WalletClient,
} from "viem";

export const managerContract = "ConfluxiaRelayerManager";

const proxyAdminAbi = parseAbi([
  "function owner() view returns (address)",
  "function upgradeAndCall(address proxy, address implementation, bytes data) payable",
]);
const timelockAbi = parseAbi([
  "function PROPOSER_ROLE() view returns (bytes32)",
  "function CANCELLER_ROLE() view returns (bytes32)",
  "function EXECUTOR_ROLE() view returns (bytes32)",
  "function hasRole(bytes32,address) view returns (bool)",
  "function getMinDelay() view returns (uint256)",
  "function getTimestamp(bytes32) view returns (uint256)",
  "function hashOperation(address,uint256,bytes,bytes32,bytes32) view returns (bytes32)",
  "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function execute(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt) payable",
  "function cancel(bytes32 id)",
]);
const managerAbi = parseAbi([
  "function NETUID() view returns (uint16)",
  "function delegate() view returns (bytes32)",
  "function feeTreasury() view returns (address)",
  "function withdrawalFeeBps() view returns (uint16)",
  "function settlementUnit() view returns (uint256)",
  "function windingDown() view returns (bool)",
]);
const migrateAbi = parseAbi(["function migrate()"]);

// Storage slots defined by ERC-1967.
const implementationSlot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
const adminSlot = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103";

type StorageType = {
  encoding: string; label: string; numberOfBytes: string;
  key?: StorageType; value?: StorageType; base?: StorageType; members?: StorageEntry[];
};
type StorageEntry = { label: string; slot: string; offset: number; type: StorageType };
type Implementation = { codeHash: Hex; migrate: boolean; layout: StorageEntry[] };
type Records = Record<Address, Implementation>;

export const recordsPath = (chainId: number) =>
  join(config.paths.ignition, "implementations", `chain-${chainId}.json`);

function readRecords(path: string): Records {
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as Records : {};
}

/// Read the compiled storage layout, with type IDs replaced by their definitions. The IDs change between builds.
export async function describeImplementation(artifacts: ArtifactManager, name: string): Promise<Implementation> {
  const artifact = await artifacts.readArtifact(name);
  const buildInfoId = await artifacts.getBuildInfoId(name);
  const outputPath = buildInfoId && await artifacts.getBuildInfoOutputPath(buildInfoId);
  if (!outputPath) throw new Error(`Build ${name} first`);
  const { output } = JSON.parse(readFileSync(outputPath, "utf8"));
  const inputName = artifact.inputSourceName ?? artifact.sourceName;
  const layout = output.contracts[inputName]?.[artifact.contractName]?.storageLayout;
  if (!layout) throw new Error(`No storage layout for ${name}. Run a clean build`);

  const entries = (list: any[]): StorageEntry[] =>
    list.map(({ label, slot, offset, type }) => ({ label, slot, offset, type: describe(type) }));
  const describe = (id: string): StorageType => {
    const { encoding, label, numberOfBytes, key, value, base, members } = layout.types[id];
    return {
      encoding, label, numberOfBytes,
      ...(key && { key: describe(key) }), ...(value && { value: describe(value) }),
      ...(base && { base: describe(base) }), ...(members && { members: entries(members) }),
    };
  };
  return {
    codeHash: keccak256(artifact.bytecode as Hex),
    migrate: artifact.abi.some((item: any) => item.type === "function" && item.name === "migrate" && item.inputs.length === 0),
    layout: entries(layout.storage),
  };
}

/// Existing variables must keep their name, position and type. New ones may only follow them.
export function layoutErrors(previous: StorageEntry[], next: StorageEntry[]): string[] {
  return previous.flatMap((entry, index) => {
    const replacement = next[index];
    if (!replacement) return [`${entry.label} was removed`];
    if (JSON.stringify(entry) === JSON.stringify(replacement)) return [];
    return [`${entry.label} (slot ${entry.slot}, ${entry.type.label}) became ` +
      `${replacement.label} (slot ${replacement.slot}, ${replacement.type.label}) or changed its definition`];
  });
}

export async function recordImplementation(
  artifacts: ArtifactManager, path: string, address: Address, name: string = managerContract,
) {
  const records = readRecords(path);
  records[getAddress(address)] ??= await describeImplementation(artifacts, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(records, null, 2)}\n`);
}

export async function readUpgradeState(client: PublicClient, proxy: Address) {
  const read = async (slot: Hex) => getAddress(slice(await client.getStorageAt({ address: proxy, slot }) ?? zeroHash, -20));
  const [implementation, proxyAdmin] = [await read(implementationSlot), await read(adminSlot)];
  if (implementation === zeroAddress || proxyAdmin === zeroAddress) {
    throw new Error(`${proxy} is not an upgradeable proxy. Earlier managers cannot be upgraded`);
  }
  const timelock = getAddress(await client.readContract({ address: proxyAdmin, abi: proxyAdminAbi, functionName: "owner" }));
  return { implementation, proxyAdmin, timelock };
}

const formatTime = (timestamp: bigint) => new Date(Number(timestamp) * 1_000).toISOString();

export type UpgradeOptions = {
  client: PublicClient;
  wallet?: WalletClient;
  artifacts: ArtifactManager;
  proxy: Address;
  path: string;
  operation?: string;
  name?: string;
  pollingInterval?: number;
  log?: (message: string) => void;
};

/// Take every step that is possible now: deploy the implementation, schedule the upgrade and execute it.
/// Run it again after the delay to finish. Returns the state that was reached.
export async function upgradeManager({
  client, wallet, artifacts, proxy, path, operation = "apply", name = managerContract, pollingInterval, log = console.log,
}: UpgradeOptions): Promise<"current" | "none" | "pending" | "unsigned" | "upgraded" | "cancelled"> {
  const { implementation, proxyAdmin, timelock } = await readUpgradeState(client, proxy);
  const account = wallet?.account;
  const timelockContract = { address: timelock, abi: timelockAbi } as const;
  const records = readRecords(path);

  // Each implementation and salt give one timelock operation. Executed salts cannot be used again.
  const findOperation = async (address: Address, { migrate }: Implementation) => {
    const data = encodeFunctionData({ abi: proxyAdminAbi, functionName: "upgradeAndCall", args: [
      proxy, address, migrate ? encodeFunctionData({ abi: migrateAbi }) : "0x",
    ] });
    for (let attempt = 0; ; attempt++) {
      const call = [proxyAdmin, 0n, data, zeroHash, toHex(attempt, { size: 32 })] as const;
      const id = await client.readContract({ ...timelockContract, functionName: "hashOperation", args: call });
      const timestamp = await client.readContract({ ...timelockContract, functionName: "getTimestamp", args: [id] });
      if (timestamp !== 1n) return { address, call, id, timestamp };
    }
  };
  type Operation = Awaited<ReturnType<typeof findOperation>>;
  const send = async (role: "PROPOSER_ROLE" | "CANCELLER_ROLE" | "EXECUTOR_ROLE", data: Hex) => {
    const roleId = await client.readContract({ ...timelockContract, functionName: role });
    if (!wallet || !account ||
        !await client.readContract({ ...timelockContract, functionName: "hasRole", args: [roleId, account.address] })) {
      log(`This signer cannot do that. Submit this transaction from the admin or multisig:\n  to: ${timelock}\n  value: 0\n  data: ${data}`);
      return;
    }
    await client.call({ account: account.address, to: timelock, data });
    const hash = await wallet.sendTransaction({ account, chain: wallet.chain, to: timelock, data });
    log(`Submitted ${hash}`);
    const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} failed`);
    return receipt;
  };

  log(`Manager ${proxy} uses implementation ${implementation}`);
  let pending: Operation | undefined;
  for (const [address, record] of Object.entries(records) as [Address, Implementation][]) {
    const candidate = await findOperation(address, record);
    if (candidate.timestamp === 0n) continue;
    log(`An upgrade to ${address} is scheduled, executable at or after ${formatTime(candidate.timestamp)}`);
    pending = candidate;
  }

  if (operation === "status") {
    if (!pending) log("No recorded upgrade is scheduled");
    return pending ? "pending" : "none";
  }
  if (operation === "cancel") {
    if (!pending) {
      log("No recorded upgrade is scheduled");
      return "none";
    }
    const data = encodeFunctionData({ abi: timelockAbi, functionName: "cancel", args: [pending.id] });
    return await send("CANCELLER_ROLE", data) ? "cancelled" : "unsigned";
  }

  const current = records[implementation];
  if (!current) throw new Error(`${path} has no storage layout for ${implementation}. Restore that file before upgrading`);
  const next = await describeImplementation(artifacts, name);
  if (pending && records[pending.address].codeHash !== next.codeHash) {
    throw new Error("The scheduled upgrade uses other code. Cancel it, or check out that code to finish it");
  }
  if (current.codeHash === next.codeHash) {
    log("The manager already runs this code");
    return "current";
  }
  const errors = layoutErrors(current.layout, next.layout);
  if (errors.length !== 0) throw new Error(`This upgrade would corrupt storage:\n  ${errors.join("\n  ")}`);

  if (!pending) {
    let address = (Object.keys(records) as Address[]).find((key) => records[key].codeHash === next.codeHash);
    if (!address) {
      if (!wallet || !account) throw new Error("Configure a funded signer to deploy the implementation");
      const artifact = await artifacts.readArtifact(name);
      const hash = await wallet.deployContract({
        account, chain: wallet.chain, abi: artifact.abi, bytecode: artifact.bytecode as Hex, args: [],
      });
      const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval });
      if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`Deployment ${hash} failed`);
      address = getAddress(receipt.contractAddress);
      await recordImplementation(artifacts, path, address, name);
      log(`Deployed implementation ${address}`);
    }
    pending = await findOperation(address, next);
  }

  const [settlementUnit, nextUnit] = [
    await client.readContract({ address: proxy, abi: managerAbi, functionName: "settlementUnit" }),
    await client.readContract({ address: pending.address, abi: managerAbi, functionName: "settlementUnit" }),
  ];
  // Pools round to the same unit and cannot change it.
  if (settlementUnit !== nextUnit) throw new Error("The new implementation changes the settlement unit");
  // Run the upgrade as the timelock, so that a broken one fails before it is scheduled or executed.
  await client.call({ account: timelock, to: proxyAdmin, data: pending.call[2] });

  if (pending.timestamp === 0n) {
    const delay = await client.readContract({ ...timelockContract, functionName: "getMinDelay" });
    const data = encodeFunctionData({ abi: timelockAbi, functionName: "schedule", args: [...pending.call, delay] });
    if (!await send("PROPOSER_ROLE", data)) return "unsigned";
    pending.timestamp = await client.readContract({ ...timelockContract, functionName: "getTimestamp", args: [pending.id] });
    log(`Scheduled the upgrade, executable at or after ${formatTime(pending.timestamp)}`);
  }
  if ((await client.getBlock()).timestamp < pending.timestamp) {
    log("Run this command again after that time to finish");
    return "pending";
  }

  const readSettings = async (blockNumber: bigint) => {
    const values: unknown[] = [];
    for (const functionName of ["NETUID", "delegate", "feeTreasury", "withdrawalFeeBps", "windingDown"] as const) {
      values.push(await client.readContract({ address: proxy, abi: managerAbi, functionName, blockNumber }));
    }
    return values.join();
  };
  const data = encodeFunctionData({ abi: timelockAbi, functionName: "execute", args: pending.call });
  const receipt = await send("EXECUTOR_ROLE", data);
  if (!receipt) return "unsigned";
  if ((await readUpgradeState(client, proxy)).implementation !== pending.address) {
    throw new Error("The proxy does not use the new implementation");
  }
  if (await readSettings(receipt.blockNumber - 1n) !== await readSettings(receipt.blockNumber)) {
    throw new Error("The manager's settings changed in the upgrade block. Review them now");
  }
  log(`Upgraded ${proxy} to ${pending.address}`);
  return "upgraded";
}
