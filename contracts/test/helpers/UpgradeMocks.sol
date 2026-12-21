// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ConfluxiaRelayerManager} from "../../contracts/confluxia/ConfluxiaRelayerManager.sol";

/// Once the manager defines its own migrate(), remove this one and adapt the tests.
contract ManagerV2Mock is ConfluxiaRelayerManager {
  uint256 public mockAdded;

  function migrate() external reinitializer(2) { mockAdded = 42; }
}

contract ManagerV3Mock is ManagerV2Mock {
  function mockVersion() external pure returns (uint256) { return 3; }
}

/// Stands for an edit that inserts a variable before the existing ones.
contract InsertedVariable { uint256 public inserted; }
contract ManagerBadLayoutMock is InsertedVariable, ConfluxiaRelayerManager {}

contract MockHostileManager {
  uint64 public constant WITHDRAWAL_FEE_DELAY = 1 days;
  uint8 private quoteMode;
  uint8 private accrueMode;
  uint256 private quote;

  function setQuote(uint256 amount) external { quote = amount; }

  function configure(uint8 quoting, uint8 accruing) external { (quoteMode, accrueMode) = (quoting, accruing); }

  /// 0 quotes the configured amount or else the whole denomination, 1 reverts, 2 uses all gas, 3 returns malformed data.
  function protocolFee(uint256 denomination) external view returns (uint256) {
    if (quoteMode == 1) revert();
    if (quoteMode == 2) while (true) {}
    if (quoteMode == 3) assembly { return(0, 64) }
    return quote == 0 ? denomination : quote;
  }

  /// 0 accepts the fee, 1 reverts, 2 uses all gas.
  function accrueProtocolFee() external payable {
    if (accrueMode == 1) revert();
    if (accrueMode == 2) while (true) {}
  }
}
