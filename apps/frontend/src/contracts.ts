import { defineChain, formatEther, keccak256, parseAbi, parseEther, toBytes, zeroHash, type Hex } from 'viem'
import { testnetDeployment } from './config/testnet'

function envInteger(value: string | undefined, fallback: number, maximum: number) {
  const text = value?.trim()
  if (!text) return fallback
  const number = Number(text)
  if (!/^\d+$/.test(text) || number < 1 || number > maximum) throw new Error(`Invalid chain or subnet setting: ${text}`)
  return number
}

export const relayNetuid = envInteger(import.meta.env.VITE_BITTENSOR_NETUID, 727, 65_535)

export const testnet = defineChain({
  id: envInteger(import.meta.env.VITE_BITTENSOR_CHAIN_ID, testnetDeployment.chainId, Number.MAX_SAFE_INTEGER),
  name: 'Bittensor EVM Testnet',
  nativeCurrency: { name: 'Testnet TAO', symbol: 'TAO', decimals: 18 },
  rpcUrls: { default: { http: [testnetDeployment.rpcUrl] } },
  testnet: true,
})

export const rpcUrl = import.meta.env.VITE_BITTENSOR_TESTNET_RPC_URL?.trim()
  || testnet.rpcUrls.default.http[0]

function poolWithValue(pool: (typeof testnetDeployment.pools)[number]) {
  return { ...pool, value: parseEther(pool.amount) }
}

/** Every deployed pool, including retired ones. Use it to read old notes and label old activity. */
export const allPools = testnetDeployment.pools.map(poolWithValue)
export type Pool = ReturnType<typeof poolWithValue>
/** The pools that accept deposits. */
export const pools = allPools.filter((pool) => !('retired' in pool && pool.retired))

export const protocol = testnetDeployment.protocol

export const poolAbi = parseAbi([
  'function deposit(bytes32 commitment) payable',
  'function withdraw(bytes proof, bytes32 root, bytes32 nullifierHash, address recipient, address relayer, uint256 fee, uint256 refund) payable',
  'event Deposit(bytes32 indexed commitment, uint32 leafIndex, uint256 timestamp)',
  'event Withdrawal(address recipient, bytes32 nullifierHash, address indexed relayer, uint256 fee)',
])

export const feeManagerAbi = parseAbi([
  'function setExitDelay(uint64 newDelay)',
  'function scheduleWithdrawalFeeUpdate(uint16 feeBps)',
  'function cancelWithdrawalFeeUpdate()',
  'function executeWithdrawalFeeUpdate()',
  'function setFeeTreasury(address treasury)',
  'function claimProtocolFees()',
  'function grantRole(bytes32 role, address account)',
  'function revokeRole(bytes32 role, address account)',
  'function scheduleDelegateUpdate(bytes32 newDelegate)',
  'function cancelDelegateUpdate()',
  'function executeDelegateUpdate()',
  'function followDelegateSwap(bytes32 newDelegate)',
  'function resolve(address operator, bytes32 evidence)',
  'function releaseExpiredFreeze(address operator)',
  'function syncCustody()',
  'function sweepSurplus()',
  'function startWindDown()',
  'error FeeAboveMaximum(uint16 feeBps)',
  'error FeeUnchanged()',
  'error FeeUpdateAlreadyScheduled()',
  'error NoScheduledFeeUpdate()',
  'error FeeUpdateNotReady(uint64 executeAfter)',
  'error FeeUpdateExpired(uint64 expiredAt)',
  'error InvalidTimelock()',
  'error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)',
  'error InvalidTreasury()',
  'error NoFeesToClaim()',
  'error TreasuryTransferFailed()',
  'error InvalidRoleAccount()',
  'error LastAdmin()',
  'error ConflictingRoles()',
  'error InvalidDelegate()',
  'error InvalidEvidence()',
  'error InvalidPosition()',
  'error UpdateAlreadyScheduled()',
  'error NoScheduledUpdate()',
  'error UpdateNotReady(uint64 executeAfter)',
  'error UpdateExpired(uint64 expiredAt)',
  'error CustodyLost()',
  'error CustodyIntact()',
  'error FreezeNotExpired(uint256 expiresAt)',
  'error SharesOutstanding()',
  'error StakingDisabled()',
  'error NoSurplus()',
  'error AlreadyWindingDown()',
  'error NotSuccessor()',
  'error InvalidStakeTransfer()',
])

/** Explanations for the custom errors an admin can run into. */
export const contractErrors: Record<string, string> = {
  AccessControlUnauthorizedAccount: 'This wallet does not have the required role.',
  InvalidRoleAccount: 'This address cannot hold a role.',
  LastAdmin: 'The last admin cannot be removed.',
  ConflictingRoles: 'One address cannot be both admin and freezer.',
  InvalidDelegate: 'Choose a different delegate hotkey.',
  UpdateAlreadyScheduled: 'A delegate change is already scheduled. Cancel it first.',
  NoScheduledUpdate: 'No delegate change is scheduled.',
  UpdateNotReady: 'The notice period has not passed yet.',
  UpdateExpired: 'The scheduled change has expired. Cancel it and schedule a new one.',
  CustodyLost: 'The relayers’ collateral is not held under that hotkey.',
  FeeAboveMaximum: 'This fee is above the contract’s maximum.',
  NoScheduledFeeUpdate: 'No fee change is scheduled.',
  InvalidTimelock: 'The exit delay must be between 1 hour and 365 days.',
  CustodyIntact: 'The collateral is still under the current delegate.',
  InvalidEvidence: 'This case is no longer open with that evidence.',
  InvalidPosition: 'This is not possible for this relayer position.',
  ExitLocked: 'The exit delay has not passed yet, or the position is frozen.',
  InsufficientShares: 'The price moved. Try again.',
  FreezeNotExpired: 'The freeze has not expired yet.',
  SharesOutstanding: 'Relayers still have open positions.',
  StakingDisabled: 'Staking is closed, or the subnet was replaced.',
  NoSurplus: 'There is no surplus to send.',
  AlreadyWindingDown: 'The wind-down has already started.',
  NotSuccessor: 'Bittensor does not record this hotkey as the successor of the current delegate. Only an admin can follow the swap.',
  InvalidStakeTransfer: 'Bittensor did not move the stake. Check that the hotkey exists.',
  FeeUpdateAlreadyScheduled: 'A fee change is already scheduled. Cancel it first.',
  FeeUpdateNotReady: 'The notice period has not passed yet.',
  FeeUpdateExpired: 'The scheduled fee change has expired. Cancel it first.',
  FeeUnchanged: 'This is already the current fee.',
  InvalidTreasury: 'This address cannot be the treasury.',
  NoFeesToClaim: 'There is nothing to send.',
  TreasuryTransferFailed: 'The treasury did not accept the payment.',
}

export const adminRole = zeroHash
export const freezerRole = keccak256(toBytes('FREEZER_ROLE'))

/** Public key of an SS58 hotkey. Pass only hotkeys from the backend: the checksum is not verified here. */
export function hotkeyBytes(hotkey: string): Hex {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let value = 0n
  for (const character of hotkey) {
    const digit = alphabet.indexOf(character)
    if (digit < 0) throw new Error('Invalid hotkey.')
    value = value * 58n + BigInt(digit)
  }
  // One network byte (42), 32 key bytes and two checksum bytes.
  const bytes = value.toString(16).padStart(70, '0')
  if (bytes.length !== 70 || !bytes.startsWith('2a')) throw new Error('Invalid hotkey.')
  return `0x${bytes.slice(2, 66)}`
}

export const feeManager = { address: protocol.feeManager, abi: feeManagerAbi } as const

const feePercent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 2 })

export function formatFeeBps(bps: number) {
  return feePercent.format(bps / 10_000)
}

export function shortHex(value: string) {
  return `${value.slice(0, 6)}…${value.slice(-4)}`
}

/** Rounded to 4 decimals. An amount too small for that must not read as zero. */
export function formatTaoRounded(value: bigint) {
  const step = 10n ** 14n
  const rounded = (value + step / 2n) / step * step
  return value > 0n && !rounded ? '<0.0001' : formatTao(rounded)
}

export function formatTao(value: bigint) {
  const [whole, decimals] = formatEther(value).split('.')
  const integer = new Intl.NumberFormat('en-US').format(BigInt(whole))
  return decimals ? `${integer}.${decimals}` : integer
}
