import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, Wallet } from 'lucide-react'
import { isAddressEqual, type Address } from 'viem'
import { usePublicClient } from 'wagmi'
import { formatTao, testnet } from './contracts'
import { apiGet, type Manager } from './api'
import { ActivityTable, type ActivityPage } from './ActivityTable'
import { CopyButton } from './Links'
import { MinerReport } from './MinerReport'
import { WorkspaceHeader } from './ProtocolHeader'
import { RelayerManagement } from './RelayerPage'
import { currentPath, subscribeToRoute } from './router'
import { useRelayInfo } from './relayInfo'
import { useSubtensorAddress } from './ss58'

function Value({ value, label }: { value: string; label: string }) {
  return <span className="identifier"><code>{value}</code><CopyButton value={value} label={`Copy ${label}`} /></span>
}

function roles(address: Address, manager?: Manager) {
  if (!manager) return []
  const includes = (list: readonly Address[]) => list.some((item) => isAddressEqual(item, address))
  return [
    includes(manager.admins) && 'Admin', includes(manager.freezers) && 'Freezer',
    isAddressEqual(manager.treasury, address) && 'Fee treasury',
  ].filter((role) => typeof role === 'string')
}

type WalletActions = { switchNetwork: () => void; switching: boolean; switchError?: string; disconnect: () => void }

function WalletDetails({ address, wrongChain, manager, switchNetwork, switching, switchError, disconnect }: {
  address: Address; wrongChain: boolean; manager?: Manager
} & WalletActions) {
  const client = usePublicClient({ chainId: testnet.id })
  const details = useQuery({
    queryKey: ['my-account', address], enabled: Boolean(client), refetchInterval: 30_000,
    queryFn: async () => {
      const [balance, sent] = await Promise.all([client!.getBalance({ address }), client!.getTransactionCount({ address })])
      return { balance, sent }
    },
  })
  const data = details.data
  const subtensor = useSubtensorAddress(address)
  const missing = details.isError ? 'Unavailable' : 'Loading…'
  const held = roles(address, manager)
  return <section className="panel explorer" aria-labelledby="wallet-title">
    <div className="record-heading">
      <span className="section-icon"><Wallet size={20} /></span>
      <div className="record-identity">
        <h2 id="wallet-title">Wallet {held.map((role) => <span className="pool-tag" key={role}>{role}</span>)}</h2>
        <Value value={address} label="wallet address" />
      </div>
      <div className="account-balance"><span>Balance</span>
        {data ? <strong>{formatTao(data.balance)} <small>TAO</small></strong> : <span role="status">{missing}</span>}</div>
    </div>
    <dl className="explorer-rows">
      <div><dt>Subtensor address</dt><dd>{subtensor.data ? <><Value value={subtensor.data} label="Subtensor address" />
        <small>Alpha held by this account counts as your wallet’s. To send TAO here, use <code>btcli evm fund</code>.</small></>
        : subtensor.isError ? 'Unavailable' : 'Loading…'}</dd></div>
      <div><dt>Network</dt><dd>Bittensor EVM Testnet (chain {testnet.id}){wrongChain && ' · your wallet is on another network'}</dd></div>
      <div><dt>Transactions sent</dt><dd>{data ? data.sent.toLocaleString('en-US') : missing}</dd></div>
    </dl>
    <div className="account-actions">
      {wrongChain && <button type="button" className="primary-button" disabled={switching} onClick={switchNetwork}>
        {switching ? 'Switching…' : 'Switch Network'}</button>}
      <button type="button" className="secondary-button" onClick={disconnect}>Disconnect</button>
      {wrongChain && switchError && <p className="feedback error" role="alert">{switchError}</p>}
    </div>
  </section>
}

function History({ address }: { address: Address }) {
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const query = useQuery({
    queryKey: ['my-history', address, cursor], refetchInterval: cursor ? false : 15_000,
    queryFn: ({ signal }) => apiGet<ActivityPage>(
      `activity?limit=15&caller=${address}` + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), signal),
  })
  const next = query.data?.next_cursor
  return <section className="panel activity-panel" aria-labelledby="my-history-title">
    <div className="panel-heading activity-heading">
      <span className="section-icon"><Activity size={19} /></span>
      <div><h2 id="my-history-title">Confluxia transactions</h2><p>Finalized transactions sent by this wallet</p></div>
    </div>
    {query.isPending && <p className="activity-empty" role="status">Loading transactions…</p>}
    {query.isError && <p className="index-note" role="status">Could not load history. <button type="button" className="text-button" onClick={() => void query.refetch()}>Retry</button></p>}
    {query.data?.items.length === 0 && <p className="activity-empty">No transactions in the indexed blocks.</p>}
    {Boolean(query.data?.items.length) && <ActivityTable items={query.data!.items} label="my-history-title" />}
    {(cursor || next) && <div className="feed-nav">
      {cursor && <button type="button" className="text-button" onClick={() => setCursors(cursors.slice(0, -1))}>Newer</button>}
      {next && <button type="button" className="text-button" onClick={() => setCursors([...cursors, next])}>Older</button>}
    </div>}
  </section>
}

const tabs = ['Wallet', 'Miner', 'Relayer', 'Activity'] as const
const tabPath = (tab: typeof tabs[number]) => tab === 'Wallet' ? '/account' : '/account/' + tab.toLowerCase()

export function AccountPage({ address, manager, connect, session, relayer, ...wallet }: {
  address?: Address; manager?: Manager; connect: () => void
  /** Transactions submitted in this browser session. */
  session: ReactNode
  relayer: Omit<Parameters<typeof RelayerManagement>[0], 'address' | 'wrongChain' | 'switchNetwork'>
} & { wrongChain: boolean } & WalletActions) {
  const path = useSyncExternalStore(subscribeToRoute, currentPath)
  const tab = tabs.find((item) => tabPath(item) === path) ?? 'Wallet'
  const info = useRelayInfo().data
  const relaying = info?.mode === 'public' && info.open
  return <>
    <WorkspaceHeader title="My account" description="Your wallet, miner, relayer and transactions." />
    {!address ? <section className="panel record-empty">
      <Wallet size={26} />
      <h2>No wallet connected</h2>
      <p>Connect a wallet to see its details.</p>
      <button type="button" className="primary-button" onClick={connect}>Connect wallet</button>
    </section> : <>
      <nav className="segmented account-tabs" aria-label="Account sections">
        {tabs.map((item) => <a key={item} href={tabPath(item)} aria-current={tab === item ? 'page' : undefined}>{item}</a>)}
      </nav>
      {tab === 'Wallet' && <WalletDetails address={address} manager={manager} {...wallet} />}
      {tab === 'Miner' && <MinerReport key={address} relaying={relaying} address={address} connect={connect} />}
      {tab === 'Relayer' && <RelayerManagement address={address} wrongChain={wallet.wrongChain} switchNetwork={wallet.switchNetwork} {...relayer} />}
      {tab === 'Activity' && <>{session}<History key={address} address={address} /></>}
    </>}
  </>
}
