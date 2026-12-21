// Confluxia

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./Confluxia.sol";
import {ConfluxiaRelayerManager} from "./ConfluxiaRelayerManager.sol";

contract TAOConfluxia is Confluxia {
  /// @notice Upper bound of 1% that this pool enforces itself, because the fee manager can be upgraded.
  /// A higher quote is reduced to this maximum.
  uint256 public constant MAX_PROTOCOL_FEE_BPS = 100;
  // Enough for the manager behind its proxy. A manager that uses more cannot consume the withdrawal's gas.
  uint256 private constant QUOTE_GAS = 100_000;
  uint256 private constant ACCRUE_GAS = 300_000;
  // One rao, the smallest amount that Bittensor settles. Smaller fractions would be lost in transfers.
  uint256 private constant SETTLEMENT_UNIT = 1e9;

  ConfluxiaRelayerManager public immutable feeManager;

  error InvalidFeeManager();
  error CombinedFeesExceedDenomination();
  error InvalidPrecision(uint256 amount);

  /// @notice The fee manager refused the fee, which went to the recipient instead.
  event ProtocolFeeSkipped(uint256 amount);

  constructor(
    IVerifier _verifier,
    IHasher _hasher,
    uint256 _denomination,
    uint32 _merkleTreeHeight,
    ConfluxiaRelayerManager _feeManager
  ) Confluxia(_verifier, _hasher, _denomination, _merkleTreeHeight) {
    if (address(_feeManager).code.length == 0) revert InvalidFeeManager();
    (bool quotesFees, bytes memory quote) = address(_feeManager).staticcall(
      abi.encodeCall(ConfluxiaRelayerManager.protocolFee, (_denomination))
    );
    if (!quotesFees || quote.length != 32) revert InvalidFeeManager();
    try _feeManager.WITHDRAWAL_FEE_DELAY() returns (uint64 delay) {
      if (delay < 1 days) revert InvalidFeeManager();
    } catch {
      revert InvalidFeeManager();
    }
    if (_denomination % SETTLEMENT_UNIT != 0) revert InvalidPrecision(_denomination);
    feeManager = _feeManager;
  }

  /// @notice Returns the fee manager for clients using the previous getter name.
  function minerPool() external view returns (address) {
    return address(feeManager);
  }

  function _processDeposit() internal override {
    require(msg.value == denomination, "Deposit must equal the pool denomination");
  }

  function _processWithdraw(
    address payable _recipient,
    address payable _relayer,
    uint256 _fee,
    uint256 _refund
  ) internal override {
    // sanity checks
    require(msg.value == 0, "Native withdrawals must not send value");
    require(_refund == 0, "Native withdrawals do not support refunds");

    if (_fee % SETTLEMENT_UNIT != 0) revert InvalidPrecision(_fee);

    uint256 amountAfterRelayer = denomination - _fee;
    uint256 protocolFee = _quoteProtocolFee();
    if (protocolFee > amountAfterRelayer) revert CombinedFeesExceedDenomination();
    bool success;
    if (protocolFee != 0) {
      // A withdrawal must not depend on the manager. Withholding gas to skip the fee leaves too little for the payment.
      (success, ) = address(feeManager).call{ value: protocolFee, gas: ACCRUE_GAS }(
        abi.encodeCall(ConfluxiaRelayerManager.accrueProtocolFee, ())
      );
      if (!success) {
        emit ProtocolFeeSkipped(protocolFee);
        protocolFee = 0;
      }
    }

    (success, ) = _recipient.call{ value: amountAfterRelayer - protocolFee }("");
    require(success, "payment to _recipient did not go thru");
    if (_fee > 0) {
      (success, ) = _relayer.call{ value: _fee }("");
      require(success, "payment to _relayer did not go thru");
    }
  }

  /// @dev The manager's quote, limited to MAX_PROTOCOL_FEE_BPS. Zero if the manager fails to quote.
  function _quoteProtocolFee() private view returns (uint256 fee) {
    (bool success, bytes memory quote) = address(feeManager).staticcall{ gas: QUOTE_GAS }(
      abi.encodeCall(ConfluxiaRelayerManager.protocolFee, (denomination))
    );
    if (!success || quote.length != 32) return 0;
    fee = abi.decode(quote, (uint256));
    uint256 maximum = denomination * MAX_PROTOCOL_FEE_BPS / 10_000;
    if (fee > maximum) fee = maximum;
    fee -= fee % SETTLEMENT_UNIT;
  }
}
