import { readFileSync } from "node:fs";
import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";
import { keccak256, parseAbi, parseEther, slice, type Hex } from "viem";

import { deployManager } from "./ConfluxiaRelayerManager.js";
import confluxiaVerifierModule from "./ConfluxiaVerifier.js";

// Generated with createCode("mimcsponge", 220) from tornadocash/circomlib at c372f14d324d57339c88451834bf2824e73bbdbc.
// The generator is by Jordi Baylina and is licensed LGPL-3.0-or-later.
const hasherBytecode = readFileSync(new URL("./bytecode/MiMCSponge.hex", import.meta.url), "utf8")
  .replace(/\s/g, "") as Hex;
const hasherBytecodeHash = "0x458c251d2198ce810a017bdf38500a919fc76524f1cf53db24aecbf0e86564d4";
if (keccak256(hasherBytecode) !== hasherBytecodeHash) {
  throw new Error("MiMC Sponge creation bytecode checksum mismatch");
}

const hasherArtifact = {
  _format: "hh-sol-artifact-1",
  contractName: "MiMCSponge",
  sourceName: "MiMCSponge",
  abi: parseAbi(["function MiMCSponge(uint256 xL, uint256 xR) pure returns (uint256, uint256)"]),
  bytecode: hasherBytecode,
  // The creation code starts with a 12-byte loader that returns the runtime.
  deployedBytecode: slice(hasherBytecode, 12),
  linkReferences: {},
  deployedLinkReferences: {},
};

export const poolDenominationsTao = ["0.1", "1", "10", "100", "1000"] as const;

export function buildConfluxiaStack(moduleId: string) {
  return buildModule(moduleId, (m) => {
    const { verifier } = m.useModule(confluxiaVerifierModule);
    const hasher = m.contract("MiMCSponge", hasherArtifact);
    const { manager: feeManager, managerImplementation, timelock } = deployManager(m);

    const poolEntries = poolDenominationsTao.map((amount) => {
      const denomination = parseEther(amount);
      const pool = m.contract("TAOConfluxia", [verifier, hasher, denomination, 20, feeManager], {
        id: `TAOConfluxia_${amount.replace(".", "_")}`,
      });
      return [amount, pool] as const;
    });
    const pools = Object.fromEntries(poolEntries) as Record<
      (typeof poolDenominationsTao)[number],
      (typeof poolEntries)[number][1]
    >;

    return { verifier, hasher, feeManager, managerImplementation, timelock, ...pools };
  });
}
