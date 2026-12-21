import { artifacts } from "hardhat";
import type { HardhatViemHelpers } from "@nomicfoundation/hardhat-viem/types";
import { encodeDeployData, encodeFunctionData, type Address, type Hex } from "viem";

type ManagerArgs = readonly [admin: Address, treasury: Address, netuid: number, delegate: Hex, freezer: Address];

const upgradeOwner = "0x000000000000000000000000000000000000dEaD";

/// The manager reads the subnet's registration block while it is initialized.
export async function installSubnet(viem: HardhatViemHelpers, netuid = 727) {
  const { deployedBytecode } = await artifacts.readArtifact("RelayPrecompiles");
  const address = "0x0000000000000000000000000000000000000803";
  await (await viem.getTestClient()).setCode({ address, bytecode: deployedBytecode as Hex });
  const subnet = await viem.getContractAt("RelayPrecompiles", address);
  await subnet.write.setSubnet([BigInt(netuid)]);
  return subnet;
}

/// Creation code of a proxy that initializes the manager.
export async function encodeManagerDeployment(implementation: Address, args: ManagerArgs) {
  const manager = await artifacts.readArtifact("ConfluxiaRelayerManager");
  const proxy = await artifacts.readArtifact("TransparentUpgradeableProxy");
  const initialization = encodeFunctionData({ abi: manager.abi, functionName: "initialize", args });
  return encodeDeployData({ abi: proxy.abi, bytecode: proxy.bytecode, args: [implementation, upgradeOwner, initialization] });
}

/// Deploy a manager behind its proxy, as the Ignition module does.
export async function deployManager(viem: HardhatViemHelpers, args: ManagerArgs) {
  if (args[2] !== 0) await installSubnet(viem, args[2]);
  const implementation = await viem.deployContract("ConfluxiaRelayerManager");
  const [deployer] = await viem.getWalletClients();
  const hash = await deployer.sendTransaction({ data: await encodeManagerDeployment(implementation.address, args) });
  const receipt = await (await viem.getPublicClient()).waitForTransactionReceipt({ hash });
  return viem.getContractAt("ConfluxiaRelayerManager", receipt.contractAddress!);
}
