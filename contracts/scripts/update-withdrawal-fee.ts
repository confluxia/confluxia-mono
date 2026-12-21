import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config, globalOptions, network } from "hardhat";
import { getAddress, isAddress, isAddressEqual, parseAbi, parseEventLogs, zeroHash, zeroAddress } from "viem";

import { paceBittensorRpc } from "./bittensor-rpc.js";

const feeManagerAbi = parseAbi([
  "function hasRole(bytes32,address) view returns (bool)",
  "function withdrawalFeeBps() view returns (uint16)",
  "function pendingWithdrawalFeeUpdate() view returns (uint16 feeBps, uint64 executeAfter)",
  "function EXECUTION_WINDOW() view returns (uint64)",
  "function scheduleWithdrawalFeeUpdate(uint16 feeBps)",
  "function executeWithdrawalFeeUpdate()",
  "function cancelWithdrawalFeeUpdate()",
  "error FeeUpdateNotReady(uint64 executeAfter)",
  "error FeeUpdateExpired(uint64 expiredAt)",
  "event WithdrawalFeeUpdateScheduled(uint16 feeBps, uint64 executeAfter)",
  "event WithdrawalFeeUpdateCancelled(uint16 feeBps, uint64 executeAfter)",
  "event WithdrawalFeeUpdated(uint16 previousFeeBps, uint16 newFeeBps)",
]);

const formatTime = (timestamp: bigint) => new Date(Number(timestamp) * 1_000).toISOString();

export default async function updateWithdrawalFee({ operation }: { operation: string }) {
  const networkName = globalOptions.network;
  if (networkName !== "bittensorTestnet" && networkName !== "bittensorMainnet") {
    throw new Error("Select bittensorTestnet or bittensorMainnet to update the withdrawal fee");
  }

  const isTestnet = networkName === "bittensorTestnet";
  const chainId = isTestnet ? 945 : 964;
  const envPrefix = isTestnet ? "CONFLUXIA_TESTNET" : "CONFLUXIA_MAINNET";
  const feeBps = /^(?:[0-9]|10)$/.test(operation) ? Number(operation) : undefined;
  if (feeBps === undefined && !["status", "execute", "cancel"].includes(operation)) {
    throw new Error("Pass a withdrawal fee from 0 to 10 basis points, status, execute, or cancel");
  }

  const addressKey = `${envPrefix}_FEE_MANAGER_ADDRESS`;
  const addressesPath = join(config.paths.ignition, "deployments", `chain-${chainId}`, "deployed_addresses.json");
  let address = process.env[addressKey]?.trim();
  if (!address && existsSync(addressesPath)) {
    const addresses = JSON.parse(readFileSync(addressesPath, "utf8")) as Record<string, unknown>;
    const recordedAddress = addresses[`Confluxia${isTestnet ? "Testnet" : "Mainnet"}#ConfluxiaRelayerManager`];
    if (typeof recordedAddress === "string") address = recordedAddress;
  }
  if (!address || !isAddress(address) || isAddressEqual(address, zeroAddress)) {
    throw new Error(`Set ${addressKey} in .env or deploy a stack with ConfluxiaRelayerManager`);
  }
  const feeManager = { address: getAddress(address), abi: feeManagerAbi };

  paceBittensorRpc(networkName);
  const connection = operation === "status"
    ? await network.create({ network: networkName, override: { accounts: [] } })
    : await network.create(networkName);
  try {
    const publicClient = await connection.viem.getPublicClient();
    if (await publicClient.getChainId() !== chainId) {
      throw new Error(`The ${networkName} RPC must report chain ID ${chainId}`);
    }
    const [pendingFee, executeAfter] = await publicClient.readContract({
      ...feeManager, functionName: "pendingWithdrawalFeeUpdate",
    });
    if (operation === "status" || feeBps !== undefined) {
      const currentFee = await publicClient.readContract({ ...feeManager, functionName: "withdrawalFeeBps" });
      console.log(`${networkName} fee manager ${feeManager.address} currently charges ${currentFee} bps`);
      if (executeAfter !== 0n) {
        console.log(`Scheduled ${pendingFee} bps, executable at or after ${formatTime(executeAfter)}`);
        // Managers deployed before the execution window was added have no expiry.
        const window = await publicClient.readContract({ ...feeManager, functionName: "EXECUTION_WINDOW" })
          .catch(() => undefined);
        if (window !== undefined) {
          console.log(`Expires at ${formatTime(executeAfter + window)}. Cancel an expired update before scheduling again`);
        }
      } else if (operation === "status") {
        console.log("No pending fee update");
      }
      if (operation === "status") return;
      if (executeAfter !== 0n) {
        if (feeBps === pendingFee) return;
        throw new Error("Cancel or execute the pending fee update before scheduling another");
      }
      if (currentFee === feeBps) return;
    } else if (executeAfter === 0n) {
      console.log("No pending fee update");
      return;
    }

    const [walletClient] = await connection.viem.getWalletClients();
    if (!walletClient) throw new Error(`Configure a funded signer for ${networkName}`);
    if (operation !== "execute") {
      const admin = await publicClient.readContract({ ...feeManager, functionName: "hasRole", args: [zeroHash, walletClient.account.address] });
      if (!admin) {
        throw new Error(`Use the private key for the manager admin on ${networkName}`);
      }
    }

    const call = { ...feeManager, account: walletClient.account };
    let eventName: "WithdrawalFeeUpdateScheduled" | "WithdrawalFeeUpdated" | "WithdrawalFeeUpdateCancelled";
    let hash;
    if (feeBps !== undefined) {
      const { request } = await publicClient.simulateContract({
        ...call, functionName: "scheduleWithdrawalFeeUpdate", args: [feeBps],
      });
      hash = await walletClient.writeContract(request);
      eventName = "WithdrawalFeeUpdateScheduled";
    } else {
      const executing = operation === "execute";
      const { request } = await publicClient.simulateContract({
        ...call, functionName: executing ? "executeWithdrawalFeeUpdate" : "cancelWithdrawalFeeUpdate",
      });
      hash = await walletClient.writeContract(request);
      eventName = executing ? "WithdrawalFeeUpdated" : "WithdrawalFeeUpdateCancelled";
    }
    console.log(`Submitted ${hash} to ${feeManager.address} on ${networkName}`);

    const receipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: 12_000 });
    const feeUpdates = parseEventLogs({ abi: feeManagerAbi, eventName, logs: receipt.logs });
    const update = feeUpdates.find((event) => isAddressEqual(event.address, feeManager.address));
    if (receipt.status !== "success" || !update) {
      throw new Error(`Transaction ${hash} did not confirm the requested operation`);
    }
    switch (update.eventName) {
      case "WithdrawalFeeUpdateScheduled":
        console.log(`Scheduled ${update.args.feeBps} bps, executable at or after ${formatTime(update.args.executeAfter)}`);
        break;
      case "WithdrawalFeeUpdated":
        console.log(`Changed the fee from ${update.args.previousFeeBps} to ${update.args.newFeeBps} bps`);
        break;
      case "WithdrawalFeeUpdateCancelled":
        console.log(`Cancelled the scheduled change to ${update.args.feeBps} bps`);
        break;
    }
  } finally {
    await connection.close();
  }
}
