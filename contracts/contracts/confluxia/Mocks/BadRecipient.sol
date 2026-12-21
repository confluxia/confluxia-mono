// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract BadRecipient {
  fallback() external {
    require(false, "this contract does not accept native currency");
  }
}
