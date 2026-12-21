// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHasher} from "../../contracts/confluxia/MerkleTreeWithHistory.sol";
import {Confluxia, IVerifier} from "../../contracts/confluxia/Confluxia.sol";
import {ConfluxiaRelayerManager} from "../../contracts/confluxia/ConfluxiaRelayerManager.sol";
import {TAOConfluxia} from "../../contracts/confluxia/TAOConfluxia.sol";

contract MockFieldHasher is IHasher {
  uint256 private constant FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

  // A deterministic test hash for exercising tree updates without a MiMC deployment.
  function MiMCSponge(uint256 left, uint256 right) external pure returns (uint256, uint256) {
    return (uint256(keccak256(abi.encode(left, right))) % FIELD, left);
  }
}

contract MockInputVerifier is IVerifier {
  // Test proofs encode the exact public inputs so that pool tests can check input binding.
  function verifyProof(bytes memory proof, uint256[6] memory inputs) external pure returns (bool) {
    return keccak256(proof) == keccak256(abi.encode(inputs));
  }
}

contract FullTAOConfluxiaMock is TAOConfluxia {
  constructor(IVerifier verifier_, IHasher hasher_, uint256 denomination_, ConfluxiaRelayerManager feeManager_)
    TAOConfluxia(verifier_, hasher_, denomination_, 20, feeManager_)
  {
    nextIndex = uint32(1) << levels;
  }
}

contract ReentrantPoolRecipient {
  Confluxia private immutable pool;
  bytes32 private immutable commitment;
  bytes public reentryError;

  constructor(Confluxia _pool, bytes32 _commitment) {
    pool = _pool;
    commitment = _commitment;
  }

  receive() external payable {
    try pool.deposit{value: msg.value}(commitment) {} catch (bytes memory reason) {
      reentryError = reason;
    }
  }
}

contract ReentrantFeeTreasury {
  ConfluxiaRelayerManager private pool;
  bool public rejectPayment = true;
  bytes public reentryError;

  function acceptPaymentsFrom(ConfluxiaRelayerManager _pool) external {
    pool = _pool;
    rejectPayment = false;
  }

  receive() external payable {
    require(!rejectPayment, "Treasury rejected payment");
    try pool.claimProtocolFees() {} catch (bytes memory reason) {
      reentryError = reason;
    }
  }
}

contract RotatingFeeTreasury {
  ConfluxiaRelayerManager private pool;
  address payable private nextTreasury;

  function configure(ConfluxiaRelayerManager _pool, address payable _nextTreasury) external {
    pool = _pool;
    nextTreasury = _nextTreasury;
  }

  receive() external payable {
    pool.setFeeTreasury(nextTreasury);
  }
}

contract MockFeeNotice {
  uint64 private immutable delay;

  constructor(uint64 delay_) { delay = delay_; }

  function protocolFee(uint256) external pure returns (uint256) { return 0; }

  function WITHDRAWAL_FEE_DELAY() external view returns (uint64) {
    require(delay != 0, "Notice unavailable");
    return delay;
  }
}
