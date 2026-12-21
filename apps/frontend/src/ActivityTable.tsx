import { allPools, formatTao } from './contracts'
import { AddressLink, CopyButton, TxLink } from './Links'
import { alpha } from './RelayersPanel'

export type Action = {
  tx_hash: string; sender: string; block_number: number; block_time: string
  method: string | null; destination: string | null; successful: boolean
  arguments?: { _recipient?: string; amount?: string } | null
  events: { name: string | null; contract: string; arguments?: { to?: string; alpha?: string; amount?: string } | null }[] | null
}
export type ActivityPage = { items: Action[]; next_cursor: string | null }
/** The filters that decide which of a batched transaction's pool events a row describes. */
export type Shown = { method?: string; pool?: string; recipient?: string }

const poolAt = (address?: string | null) => allPools.find((pool) => pool.address.toLowerCase() === address?.toLowerCase())
const same = (a?: string, b?: string) => a?.toLowerCase() === b?.toLowerCase()

/** What a relayer manager call moves: alpha collateral, or TAO that the contract pays out. */
function managed(item: Action) {
  for (const { name, arguments: values } of item.events ?? []) {
    if ((name === 'Staked' || name === 'Exited') && values?.alpha) return alpha(values.alpha) + ' alpha'
    if ((name === 'TaoRedeemed' || name === 'ProtocolFeesClaimed' || name === 'SurplusSwept') && values?.amount) {
      return formatTao(BigInt(values.amount)) + ' TAO'
    }
  }
  // A reverted stake emits no event. An exit request names no amount, because it covers the whole position.
  if (item.method === 'stake' && item.arguments?.amount) return alpha(item.arguments.amount) + ' alpha'
  return item.method === 'requestExit' ? 'Whole stake' : '—'
}

/** The amount that a row moves, and who a withdrawal pays. */
function movement(item: Action, shown: Shown) {
  const events = (item.events ?? []).filter((e) => (e.name === 'Deposit' || e.name === 'Withdrawal')
    && (!shown.pool || same(e.contract, shown.pool))
    && (shown.method !== 'withdraw' || e.name === 'Withdrawal')
    && (shown.method !== 'deposit' || e.name === 'Deposit')
    && (!shown.recipient || same(e.arguments?.to, shown.recipient)))
  // A reverted call emits no events, so its pool and recipient come from the call itself.
  const direct = item.method === 'deposit' || item.method === 'withdraw' ? poolAt(item.destination) : undefined
  const pools = events.length ? events.map((e) => poolAt(e.contract)).filter((pool) => pool !== undefined)
    : direct ? [direct] : []
  const recipients = events.flatMap((e) => e.arguments?.to ?? [])
  if (!events.length && item.method === 'withdraw' && item.arguments?._recipient) recipients.push(item.arguments._recipient)
  return {
    amount: pools.length ? formatTao(pools.reduce((total, pool) => total + pool.value, 0n)) + ' TAO' : managed(item),
    recipients: [...new Set(recipients)],
  }
}

export function ActivityTable({ items, shown = {}, label }: { items: Action[]; shown?: Shown; label: string }) {
  return <div className="table-scroll"><table className="activity-table" aria-labelledby={label}>
    <thead><tr><th>Caller</th><th>Method</th><th>Amount</th><th>Recipient</th><th>Tx hash</th><th>Time</th><th>Status</th><th>Block</th></tr></thead>
    <tbody>{items.map((item) => {
      const { amount, recipients } = movement(item, shown)
      return <tr key={item.tx_hash}>
        <td><AddressLink address={item.sender} /></td>
        <th scope="row">{item.method ?? item.events?.find((e) => e.name)?.name ?? 'Contract call'}</th>
        <td>{amount}</td>
        <td>{recipients.length ? recipients.map((to) => <AddressLink key={to} address={to} />) : '—'}</td>
        <td><div className="tx-hash"><TxLink hash={item.tx_hash} /><CopyButton value={item.tx_hash} label="Copy transaction hash" /></div></td>
        <td><time dateTime={item.block_time}>{new Date(item.block_time).toLocaleString()}</time></td>
        <td><span className={'tx-status ' + (item.successful ? 'confirmed' : 'reverted')}>{item.successful ? 'Confirmed' : 'Reverted'}</span></td>
        <td>#{item.block_number.toLocaleString('en-US')}</td>
      </tr>
    })}</tbody>
  </table></div>
}
