import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import hardhatToolboxViem from "@nomicfoundation/hardhat-toolbox-viem";
import { configVariable, defineConfig, task } from "hardhat/config";

const envFile = new URL("./.env", import.meta.url);
if (existsSync(envFile)) {
  loadEnvFile(envFile);
}

const optimizer = { enabled: true, runs: 200 };
const outputSelection = { "*": { "*": ["storageLayout"] } };

export default defineConfig({
  plugins: [hardhatToolboxViem],
  tasks: [
    task("update-withdrawal-fee", "Manage the shared withdrawal fee schedule")
      .addPositionalArgument({ name: "operation", description: "Fee rate (0 to 10 bps), status, execute, or cancel" })
      .setAction(() => import("./scripts/update-withdrawal-fee.js"))
      .build(),
    task("upgrade-relayer-manager", "Upgrade the relayer manager behind its proxy")
      .addPositionalArgument({ name: "operation", description: "apply, status or cancel", defaultValue: "apply" })
      .setAction(() => import("./scripts/upgrade-relayer-manager.js"))
      .build(),
  ],
  solidity: {
    // The upgrade script needs storage layouts. Deployments and upgrades use the production profile, which does not
    // inherit settings from the default one. Its EVM version is the one used on Bittensor so far.
    profiles: {
      default: {
        version: "0.8.24",
        settings: { evmVersion: "cancun", optimizer, outputSelection },
      },
      production: {
        version: "0.8.24",
        settings: { evmVersion: "shanghai", optimizer, outputSelection },
      },
    },
    npmFilesToBuild: [
      "@openzeppelin/contracts/governance/TimelockController.sol",
      "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol",
      "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol",
    ],
  },
  networks: {
    bittensorMainnet: {
      type: "http",
      chainType: "l1",
      chainId: 964,
      url: process.env.BITTENSOR_MAINNET_RPC_URL?.trim() || "https://lite.chain.opentensor.ai",
      accounts: [configVariable("BITTENSOR_MAINNET_PRIVATE_KEY")],
    },
    bittensorTestnet: {
      type: "http",
      chainType: "l1",
      chainId: 945,
      url: process.env.BITTENSOR_TESTNET_RPC_URL?.trim() || "https://test.chain.opentensor.ai",
      accounts: [configVariable("BITTENSOR_TESTNET_PRIVATE_KEY")],
    },
  },
});
