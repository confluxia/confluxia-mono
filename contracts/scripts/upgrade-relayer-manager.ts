import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { HardhatRuntimeEnvironment } from "hardhat/types/hre";
import { getAddress, isAddress, zeroAddress } from "viem";

import { paceBittensorRpc } from "./bittensor-rpc.js";
import { recordsPath, upgradeManager } from "./manager-upgrades.js";

export default async function upgradeRelayerManager({ operation }: { operation: string }, hre: HardhatRuntimeEnvironment) {
  const networkName = hre.globalOptions.network;
  if (networkName !== "bittensorTestnet" && networkName !== "bittensorMainnet") {
    throw new Error("Select bittensorTestnet or bittensorMainnet to upgrade the relayer manager");
  }
  if (!["apply", "status", "cancel"].includes(operation)) throw new Error("Pass apply, status or cancel");
  const isTestnet = networkName === "bittensorTestnet";
  const chainId = isTestnet ? 945 : 964;

  const addressKey = `CONFLUXIA_${isTestnet ? "TESTNET" : "MAINNET"}_FEE_MANAGER_ADDRESS`;
  const addressesPath = join(hre.config.paths.ignition, "deployments", `chain-${chainId}`, "deployed_addresses.json");
  let proxy = process.env[addressKey]?.trim();
  if (!proxy && existsSync(addressesPath)) {
    proxy = JSON.parse(readFileSync(addressesPath, "utf8"))[`Confluxia${isTestnet ? "Testnet" : "Mainnet"}#ConfluxiaRelayerManager`];
  }
  if (!proxy || !isAddress(proxy) || proxy === zeroAddress) throw new Error(`Set ${addressKey} in .env or deploy a stack first`);

  if (operation === "apply") {
    await hre.tasks.getTask("build").run({ noTests: true });
    if (!isTestnet) {
      if (!process.stdin.isTTY) throw new Error("Run the mainnet upgrade from an interactive terminal");
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await prompt.question(`Type 'upgrade mainnet' to continue with ${proxy}: `);
      prompt.close();
      if (answer.trim() !== "upgrade mainnet") throw new Error("Mainnet upgrade cancelled");
    }
  }

  paceBittensorRpc(networkName);
  const connection = operation === "status"
    ? await hre.network.create({ network: networkName, override: { accounts: [] } })
    : await hre.network.create(networkName);
  try {
    const client = await connection.viem.getPublicClient();
    if (await client.getChainId() !== chainId) throw new Error(`The ${networkName} RPC must report chain ID ${chainId}`);
    const [wallet] = operation === "status" ? [] : await connection.viem.getWalletClients();
    await upgradeManager({
      client, wallet, artifacts: hre.artifacts, proxy: getAddress(proxy), path: recordsPath(chainId), operation,
      pollingInterval: 12_000,
    });
  } finally {
    await connection.close();
  }
}
