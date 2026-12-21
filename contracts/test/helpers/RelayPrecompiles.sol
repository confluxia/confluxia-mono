// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract RelayPrecompiles {
  uint256 public custody;
  uint256 public haircut;
  uint256 public extra;
  function setExtra(uint256 amount) external { extra = amount; }
  bool public fail;
  bool public skipReturn;
  bytes32 public destination;
  // Test hotkey 727 unless swapHotkey moved the stake.
  bytes32 private swapped;
  // Alpha that the manager's coldkey holds under any other hotkey, for example after a donation.
  mapping(bytes32 => uint256) public otherStake;
  function setOtherStake(bytes32 hotkey, uint256 amount) external { otherStake[hotkey] = amount; }
  uint256 public exitDust;
  bool public enforceAllowance;
  mapping(address => mapping(address => uint256)) public allowance;

  uint256 private customSubnet;

  function setSubnet(uint256 netuid) external { customSubnet = netuid; }
  function subnet() private view returns (uint256) { return customSubnet == 0 ? 727 : customSubnet; }
  function swapHotkey(bytes32 hotkey) external { swapped = hotkey; }
  function setExitDust(uint256 amount) external { exitDust = amount; }
  function requireAllowance() external { enforceAllowance = true; }
  function approve(address spender, uint256 netuid, uint256 amount) external {
    require(netuid == subnet());
    allowance[msg.sender][spender] = amount;
  }
  function held() private view returns (bytes32) { return swapped == 0 ? bytes32(uint256(727)) : swapped; }
  uint256 public spot;
  uint256 public moving;
  uint256 public sale;

  function setCustody(uint256 amount) external { custody = amount; }
  function configure(uint256 fee, bool reject, bool skip) external {
    haircut = fee;
    fail = reject;
    skipReturn = skip;
  }
  function prices(uint256 spot_, uint256 moving_, uint256 sale_) external {
    spot = spot_;
    moving = moving_;
    sale = sale_;
  }

  function addressMapping(address who) external pure returns (bytes32) {
    return bytes32(uint256(uint160(who)));
  }
  function getStake(bytes32 hotkey, bytes32, uint256 netuid) external view returns (uint256) {
    require(netuid == subnet());
    return hotkey == held() ? custody : otherStake[hotkey];
  }
  function transferStakeFrom(address source, address target, bytes32 hotkey, uint256 from, uint256 to, uint256 amount) external {
    require(!fail && from == subnet() && to == subnet() && msg.sender == target && hotkey == held());
    if (enforceAllowance) allowance[source][msg.sender] -= amount;
    custody += amount - haircut + extra;
  }
  function transferStake(bytes32 who, bytes32 hotkey, uint256 from, uint256 to, uint256 amount) external {
    require(!fail && from == subnet() && to == subnet() && hotkey == held());
    destination = who;
    if (!skipReturn) custody = custody - amount + exitDust;
  }
  function moveStake(bytes32 origin, bytes32 target, uint256 from, uint256 to, uint256 amount) external {
    require(!fail && from == subnet() && to == subnet() && origin == held() && amount <= custody);
    if (skipReturn) return;
    otherStake[origin] = custody - amount;
    custody = otherStake[target] + amount;
    otherStake[target] = 0;
    swapped = target;
  }
  mapping(bytes32 => bytes32) private successors;
  function setSuccessor(bytes32 hotkey, bytes32 successor) external { successors[hotkey] = successor; }
  function getHotkeySuccessor(bytes32 hotkey, uint16) external view returns (bool, bytes32) {
    return (successors[hotkey] != 0, successors[hotkey]);
  }
  uint64 private registration;
  bool private dissolved;
  function setRegistration(uint64 blockNumber) external { registration = blockNumber; dissolved = blockNumber == 0; }
  function getNetworkRegistrationBlock(uint16 id) external view returns (uint64) {
    require(id == subnet());
    return dissolved ? 0 : registration == 0 ? 100 : registration;
  }
  function getAlphaPrice(uint16 id) external view returns (uint256) {
    require(id == subnet());
    return spot;
  }
  function getMovingAlphaPrice(uint16 id) external view returns (uint256) {
    require(id == subnet());
    return moving;
  }
  function simSwapAlphaForTao(uint16 id, uint64) external view returns (uint256) {
    require(id == subnet());
    return sale;
  }
}
