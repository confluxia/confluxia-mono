import { getAddress, type Address, type Hex } from 'viem'
import { feeManager, pools, testnet, type Pool } from './contracts'

/** Finalized data from the Confluxia backend. Only wallet actions use the RPC directly. */
export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(20_000)
  const response = await fetch('/api/v1/' + path, {
    cache: 'no-store', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch((error) => {
    if (signal?.aborted) throw error
    return null
  })
  if (!response?.ok) throw new Error('Confluxia data is unavailable. Please retry shortly.')
  return response.json()
}

type Status = { chain_id: number; synced: boolean; indexed_through: number; contracts: { address: string }[] }

export async function readStatus(signal?: AbortSignal) {
  const status = await apiGet<Status>('status', signal)
  const indexed = new Set(status.contracts.map(({ address }) => address.toLowerCase()))
  if (status.chain_id !== testnet.id || ![feeManager, ...pools].every(({ address }) => indexed.has(address.toLowerCase()))) {
    throw new Error('The Confluxia service uses different contracts than this app. Reload the page or try again later.')
  }
  return { synced: status.synced, blockNumber: status.indexed_through }
}

type PoolRow = {
  address: string; balance_wei: string | null; next_index: number; levels: number
  zero_value: string; last_root: Hex; history_complete: boolean
}

export async function readPools(signal?: AbortSignal) {
  const { block_number, items } = await apiGet<{ block_number: number; items: PoolRow[] }>('pools', signal)
  return {
    blockNumber: block_number,
    pools: items.map((row) => ({
      address: row.address.toLowerCase(), deposits: row.next_index, levels: row.levels, zero: BigInt(row.zero_value),
      root: row.last_root, complete: row.history_complete,
      balance: row.balance_wei === null ? undefined : BigInt(row.balance_wei),
    })),
  }
}

export function findPool(data: Awaited<ReturnType<typeof readPools>> | undefined, pool: Pool) {
  return data?.pools.find(({ address }) => address === pool.address.toLowerCase())
}

type ManagerRow = {
  block_number: number; block_time: string; admins: Address[]; treasury: Address; accrued_fees_wei: string
  withdrawal_fee_bps: number; max_withdrawal_fee_bps: number; withdrawal_fee_delay: number; exit_delay: number
  pending_fee: { fee_bps: number; execute_after: number; expires_at: number } | null
  pending_exit_delay: { delay: number; effective_at: number } | null
  netuid: number; freezers: Address[]; delegate: string | null; max_freeze: number
  custody_rao: string | null; recorded_custody_rao: string; custody_lost: boolean; settlement_unit: number; total_shares: string; surplus_wei: string
  pending_delegate: { delegate: string; execute_after: number; expires_at: number } | null
  /** Null if the deployed contract predates winding down and following hotkey swaps. */
  winding_down?: boolean | null
  /** True once another subnet uses the netuid. Null if unknown. */
  subnet_replaced?: boolean | null
}

export async function readManager(signal?: AbortSignal) {
  const row = await apiGet<ManagerRow>('manager', signal)
  // The contract compares deadlines with the block timestamp, not the visitor's clock.
  const now = Date.parse(row.block_time) / 1000
  const { pending_fee: fee, pending_exit_delay: delay, pending_delegate: delegate } = row
  const surplus = BigInt(row.surplus_wei)
  const schedule = (update: { execute_after: number; expires_at: number }) => ({
    executeAfter: update.execute_after, expired: now >= update.expires_at,
    ready: now >= update.execute_after && now < update.expires_at,
  })
  return {
    blockNumber: row.block_number,
    admins: row.admins.map((address) => getAddress(address)),
    treasury: getAddress(row.treasury),
    accrued: BigInt(row.accrued_fees_wei),
    rate: row.withdrawal_fee_bps,
    maxFeeBps: row.max_withdrawal_fee_bps,
    feeDelay: row.withdrawal_fee_delay,
    exitDelay: row.exit_delay,
    pendingExitDelay: delay && delay.effective_at > now ? { delay: delay.delay, effectiveAt: delay.effective_at } : null,
    pending: fee && { rate: fee.fee_bps, ...schedule(fee) },
    now, netuid: row.netuid,
    freezers: row.freezers.map((address) => getAddress(address)),
    delegate: row.delegate, pendingDelegate: delegate && { delegate: delegate.delegate, ...schedule(delegate) },
    custody: row.custody_rao, custodyLost: row.custody_lost, totalShares: BigInt(row.total_shares),
    recordedCustody: row.recorded_custody_rao,
    // Only whole rao can be sent.
    surplus: surplus - surplus % BigInt(row.settlement_unit),
    maxFreeze: row.max_freeze, windingDown: row.winding_down ?? null, subnetReplaced: row.subnet_replaced ?? false,
  }
}

export type Manager = Awaited<ReturnType<typeof readManager>>
export type PendingFeeUpdate = NonNullable<Manager['pending']>
