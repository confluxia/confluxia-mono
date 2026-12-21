import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import type { IgnitionModuleBuilder } from "@nomicfoundation/ignition-core";

/// Deploys the manager behind a transparent proxy. The proxy creates its own ProxyAdmin, owned by the timelock.
/// Only the admin can schedule, cancel and execute upgrades, after `upgradeDelay` seconds.
export function deployManager(m: IgnitionModuleBuilder) {
  const admin = m.getParameter<string>("admin");
  const managerImplementation = m.contract("ConfluxiaRelayerManager", [], { id: "ManagerImplementation" });
  const timelock = m.contract("TimelockController", [
    m.getParameter<number>("upgradeDelay"), [admin], [admin], "0x0000000000000000000000000000000000000000",
  ], { id: "UpgradeTimelock" });
  const initialization = m.encodeFunctionCall(managerImplementation, "initialize", [
    admin,
    m.getParameter<string>("treasury"),
    m.getParameter<number>("netuid"),
    m.getParameter<string>("delegate"),
    m.getParameter<string>("freezer"),
  ]);
  const proxy = m.contract("TransparentUpgradeableProxy", [managerImplementation, timelock, initialization], {
    id: "ConfluxiaRelayerManagerProxy",
  });
  // The fee command and the backend look this address up by name, so it must be the proxy.
  const manager = m.contractAt("ConfluxiaRelayerManager", proxy, { id: "ConfluxiaRelayerManager" });
  return { manager, managerImplementation, timelock };
}

export default buildModule("ConfluxiaRelayerManager", deployManager);
