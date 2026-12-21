import { buildModule } from "@nomicfoundation/hardhat-ignition/modules";

export default buildModule("ConfluxiaVerifier", (m) => {
  const verifier = m.contract("Verifier", [], { id: "VerifierV2" });

  return { verifier };
});
