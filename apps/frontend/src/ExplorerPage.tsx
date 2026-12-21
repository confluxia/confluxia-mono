import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Activity, ArrowLeft, ArrowRight, Box, CircleCheck, CircleX, Clock3, CodeXml, FileText,
  ListTree, RefreshCw, SearchX, Wallet,
} from 'lucide-react'
import { useConnection, usePublicClient } from 'wagmi'
import { isAddress, isHash, type Address, type Hash } from 'viem'
import { apiGet } from './api'
import { allPools, formatTao, protocol, testnet } from './contracts'
import { AddressLink, CopyButton, TxLink } from './Links'
import { WorkspaceHeader } from './ProtocolHeader'
import { currentPath, replacePath, subscribeToRoute } from './router'

type Event = { index: number; contract: string; name: string | null; arguments: Record<string, unknown> | null }
type Indexed = {
  tx_hash: Hash; block_number: number; block_time: string; sender: string; destination: string | null
  created_contract: string | null; value_wei: string; successful: boolean; method: string | null
  gas_cost_wei?: string | null; source: 'ethereum' | 'native'; events: Event[] | null
}
type Page = { items: Indexed[]; next_cursor: string | null }

function label(address: string) {
  const lower = address.toLowerCase()
  const pool = allPools.find((item) => item.address.toLowerCase() === lower)
  if (pool) return `${pool.amount} TAO pool`
  const known: Record<string, string> = {
    [protocol.feeManager.toLowerCase()]: 'Relayer manager', [protocol.timelock.toLowerCase()]: 'Upgrade timelock',
    [protocol.hasher.toLowerCase()]: 'MiMC hasher', [protocol.verifier.toLowerCase()]: 'Verifier',
  }
  return known[lower]
}

function Identifier({ value, label, link = false }: { value: string; label: string; link?: boolean }) {
  return <span className="identifier">
    {link ? <AddressLink address={value} full /> : <code>{value}</code>}
    <CopyButton value={value} label={`Copy ${label}`} />
  </span>
}

function Party({ address }: { address: string }) {
  const name = label(address)
  return <><Identifier value={address} label="address" link />{name && <span className="tx-status">{name}</span>}</>
}

function Status({ successful }: { successful?: boolean }) {
  if (successful === undefined) return <span className="tx-status"><Clock3 size={14} /> Pending</span>
  return successful
    ? <span className="tx-status confirmed"><CircleCheck size={14} /> Confirmed</span>
    : <span className="tx-status reverted"><CircleX size={14} /> Reverted</span>
}

function Block({ number, time }: { number: number | bigint; time?: string }) {
  return <><span>#{number.toLocaleString('en-US')}</span>
    {time && <time dateTime={time}>{new Date(time).toLocaleString()}</time>}</>
}

function Retry({ refresh, busy }: { refresh: () => void; busy: boolean }) {
  return <button type="button" className="text-button retry" disabled={busy} onClick={refresh}>
    <RefreshCw size={14} /> {busy ? 'Retrying…' : 'Retry'}
  </button>
}

function eventValue(name: string, raw: unknown): ReactNode {
  if (typeof raw === 'string') {
    if (isAddress(raw, { strict: false })) return <Party address={raw} />
    if (isHash(raw)) return <Identifier value={raw} label={name} />
  }
  return typeof raw === 'object' ? JSON.stringify(raw) : String(raw)
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return <dl className="explorer-rows">{rows.map(([term, detail]) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}</dl>
}

function Transaction({ hash }: { hash: Hash }) {
  const client = usePublicClient({ chainId: testnet.id })
  const query = useQuery({
    queryKey: ['explorer-tx', hash], enabled: Boolean(client), retry: false,
    queryFn: async () => {
      // The backend keeps Confluxia transactions for good. The node has any transaction, but only recent ones.
      const indexed = await apiGet<Indexed>('transactions/' + hash).catch(() => null)
      const [tx, receipt] = await Promise.all([
        client!.getTransaction({ hash }).catch(() => null), client!.getTransactionReceipt({ hash }).catch(() => null)])
      return indexed || tx ? { indexed, tx, receipt } : null
    },
  })
  const { indexed, tx, receipt } = query.data ?? {}
  const successful = indexed?.successful ?? (receipt ? receipt.status === 'success' : undefined)
  const block = indexed?.block_number ?? tx?.blockNumber
  const to = indexed ? indexed.destination ?? indexed.created_contract : tx?.to ?? receipt?.contractAddress
  const fee = receipt ? receipt.gasUsed * receipt.effectiveGasPrice : indexed?.gas_cost_wei ? BigInt(indexed.gas_cost_wei) : undefined
  const events = indexed?.events ?? []

  return <>
    <section className="panel explorer" aria-labelledby="hash-title">
      <div className="record-heading">
        <span className="section-icon"><FileText size={20} /></span>
        <div className="record-identity">
          <h2 id="hash-title">Transaction hash</h2>
          <Identifier value={hash} label="transaction hash" />
        </div>
        {query.data && <Status successful={successful} />}
      </div>
      {query.isPending ? <p className="activity-empty" role="status">Loading transaction…</p>
        : !indexed && !tx ? <div className="record-empty" role="status">
          <SearchX size={24} />
          <strong>Transaction unavailable</strong>
          <p>It may still be pending or outside the node’s recent history.</p>
          <Retry refresh={() => void query.refetch()} busy={query.isFetching} />
        </div> : <>
          <dl className="record-metrics">
            <div><dt>Value</dt><dd>{formatTao(indexed ? BigInt(indexed.value_wei) : tx!.value)} <small>TAO</small></dd></div>
            <div><dt>Gas fee</dt><dd>{fee === undefined ? '—' : <>{formatTao(fee)} <small>TAO</small></>}</dd></div>
            <div><dt>Block</dt><dd>{block == null ? '—' : <Block number={block} time={indexed?.block_time} />}</dd></div>
          </dl>
          <Rows rows={[
            ['From', <Party address={indexed ? indexed.sender : tx!.from} />],
            ['To', to ? <Party address={to} /> : '—'],
            ...(indexed?.method ? [['Method', <code>{indexed.method}</code>] as [string, ReactNode]] : []),
          ]} />
        </>}
    </section>
    {events.length > 0 && <section className="panel activity-panel explorer" aria-labelledby="events-title">
      <div className="panel-heading activity-heading">
        <span className="section-icon"><ListTree size={20} /></span>
        <h2 id="events-title">Event log</h2><span className="pool-tag">{events.length}</span>
      </div>
      {events.map((event) => <article className="explorer-event" key={event.index}>
        <h3><span>#{event.index}</span> {event.name ?? 'Event'}</h3>
        <Rows rows={[['Contract', <Party address={event.contract} />],
          ...Object.entries(event.arguments ?? {}).map(([name, raw]) => [name, eventValue(name, raw)] as [string, ReactNode])]} />
      </article>)}
    </section>}
  </>
}

/** Indexed transactions that an address sent, or for a contract, that call it or that it emits. */
function TransactionHistory({ address, by, enabled }: { address: Address; by: 'caller' | 'contract' | 'pool'; enabled: boolean }) {
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const activity = useQuery({
    queryKey: ['explorer-activity', address, by, cursor], enabled,
    queryFn: ({ signal }) => apiGet<Page>(`activity?limit=15&${by}=${address}` + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), signal),
  })
  const next = activity.data?.next_cursor
  return <section className="panel activity-panel explorer" aria-labelledby="history-title">
    <div className="panel-heading activity-heading">
      <span className="section-icon"><Activity size={20} /></span>
      <div><h2 id="history-title">Confluxia transactions</h2>
        <p>{by === 'caller' ? 'Indexed transactions sent by this address.' : 'Indexed calls and events for this contract.'}</p>
      </div>
    </div>
    {activity.isPending && <p className="activity-empty" role="status">Loading transactions…</p>}
    {activity.isError && <p className="activity-empty" role="status">Could not load history.
      <Retry refresh={() => void activity.refetch()} busy={activity.isFetching} /></p>}
    {activity.data?.items.length === 0 && <p className="activity-empty"><Clock3 size={18} /> No transactions in the indexed blocks.</p>}
    {Boolean(activity.data?.items.length) && <table className="history-table" aria-labelledby="history-title">
      <thead><tr><th>Action</th><th>Transaction hash</th><th>Block</th><th>Status</th></tr></thead>
      <tbody>{activity.data?.items.map((item) => <tr key={item.tx_hash}>
        <th scope="row">{item.events?.find((event) => event.name)?.name ?? item.method ?? 'Contract call'}</th>
        <td><div className="tx-hash"><TxLink hash={item.tx_hash} /><CopyButton value={item.tx_hash} label="Copy transaction hash" /></div></td>
        <td><Block number={item.block_number} time={item.block_time} /></td>
        <td><Status successful={item.successful} /></td>
      </tr>)}</tbody>
    </table>}
    {(cursor || next) && <div className="feed-nav">
      {cursor && <button className="text-button" onClick={() => setCursors(cursors.slice(0, -1))}><ArrowLeft size={14} /> Newer</button>}
      {next && <button className="text-button" onClick={() => setCursors([...cursors, next])}>Older <ArrowRight size={14} /></button>}
    </div>}
  </section>
}

function AddressDetails({ address }: { address: Address }) {
  const client = usePublicClient({ chainId: testnet.id })
  const account = useQuery({
    queryKey: ['explorer-account', address], enabled: Boolean(client),
    queryFn: async () => {
      const [balance, code] = await Promise.all([client!.getBalance({ address }), client!.getCode({ address })])
      return { balance, contract: Boolean(code && code !== '0x') }
    },
  })
  // A contract's history is what calls it or what it emits. A wallet's is what it sends.
  const isPool = allPools.some(pool => pool.address.toLowerCase() === address.toLowerCase())
  const by = isPool ? 'pool' : account.data?.contract ? 'contract' : 'caller'
  const name = label(address)
  const contract = name || account.data?.contract
  return <>
    <section className="panel explorer" aria-labelledby="address-title">
      <div className="record-heading">
        <span className="section-icon">{contract ? <CodeXml size={21} /> : account.data ? <Wallet size={20} /> : <Box size={20} />}</span>
        <div className="record-identity">
          <h2 id="address-title">{contract ? 'Contract address' : account.data ? 'Wallet address' : 'Address'}
            {name && <span className="pool-tag">{name}</span>}
          </h2>
          <Identifier value={address} label="account address" />
        </div>
        <div className="account-balance">
          <span>Balance</span>
          {account.data ? <strong>{formatTao(account.data.balance)} <small>TAO</small></strong>
            : account.isError ? <span>Unavailable <Retry refresh={() => void account.refetch()} busy={account.isFetching} /></span>
            : <span role="status">Loading…</span>}
        </div>
      </div>
    </section>

    <TransactionHistory address={address} by={by} enabled={Boolean(account.data) || account.isError} />
  </>
}

/** Keeps your own account page on the connected account when the wallet switches. Other addresses stay. */
function useFollowWallet() {
  const { address } = useConnection()
  const previous = useRef(address)
  useEffect(() => {
    if (!address) return
    const before = previous.current
    previous.current = address
    if (before && before !== address && currentPath().toLowerCase() === '/address/' + before.toLowerCase()) {
      replacePath('/address/' + address)
    }
  }, [address])
}

export function ExplorerPage() {
  useFollowWallet()
  const route = useSyncExternalStore(subscribeToRoute, currentPath)
  const [, kind, id = ''] = route.split('/')
  const transaction = kind === 'tx'
  return <>
    <WorkspaceHeader title={transaction ? 'Transaction' : 'Account'}
      description={transaction ? 'Execution details and events on Bittensor EVM Testnet.' : 'Balance and Confluxia activity on Bittensor EVM Testnet.'} />
    {transaction && isHash(id) ? <Transaction key={id} hash={id} />
      : kind === 'address' && isAddress(id, { strict: false }) ? <AddressDetails key={id} address={id} />
      : <section className="panel record-empty" role="alert">
        <SearchX size={26} />
        <h2>Invalid {transaction ? 'transaction hash' : 'address'}</h2>
        <p>Check that the link includes the full {transaction ? 'transaction hash' : 'EVM address'}.</p>
        <a className="secondary-button" href="/activity">View network activity <ArrowRight size={16} /></a>
      </section>}
  </>
}
