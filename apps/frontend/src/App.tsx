import { MinersPage } from './MinersPage'
import { ExplorerPage } from './ExplorerPage'
import { AccountPage } from './AccountPage'
import { AddressLink, CopyButton, TxLink } from './Links'
import { RelayerPage, relayerActions, type RelayerCall } from './RelayerPage'
import { RelayedWithdrawal } from './RelayedWithdrawal'
import { SignPage } from './SignPage'
import { orbitLogo, PoolHero, WorkspaceHeader } from './ProtocolHeader'
import { PoolInsights } from './PoolInsights'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity, Users, ArrowDownToLine, ArrowUpFromLine, BookOpen, Box, Check, ArrowRight, Clock3, CirclePercent,
  CodeXml, Download, FileKey2, Layers3, LockKeyhole, Menu, Network, PanelLeftClose, PanelLeftOpen, Radio, ShieldCheck,
  Wallet, X, RadioTower, RefreshCw,
} from 'lucide-react'
import { BaseError, ContractFunctionRevertedError, getAddress, isAddress, isAddressEqual, zeroAddress, type Hash } from 'viem'
import { useConnect, useConnection, useConnectors, useDisconnect, usePublicClient, useSwitchChain, useWriteContract } from 'wagmi'
import { apiGet, findPool, readManager, readPools, readStatus } from './api'
import { allPools, contractErrors, feeManager, formatFeeBps, formatTao, poolAbi, pools, protocol, shortHex, testnet } from './contracts'
import { createNote, hashCommitment, parseNote } from './notes'
import { prepareWithdrawal } from './proofs'
import { ThemeToggle } from './ThemeToggle'
import { AdminPage, feeManagerActions, type FeeManagerCall } from './AdminPage'
import { AnalyticsPage } from './AnalyticsPage'
import { ScheduledFeeBanner } from './FeeUpdateNotice'
import { currentPath, subscribeToRoute, navigate, replacePath } from './router'

type Modal = 'wallet' | 'contracts' | 'guide' | 'note'
type Action = 'Deposit' | 'Withdraw' | 'Claim fees' | typeof feeManagerActions[keyof typeof feeManagerActions]
  | typeof relayerActions[keyof typeof relayerActions]
type Transaction = { hash: Hash; action: Action; amount: string; status: 'Submitted' | 'Confirmed' | 'Reverted' | 'Cancelled' | 'Replaced' }

const compactSidebarQuery = '(max-width: 860px)'
const adminPath = '/admin'
const analyticsPath = '/admin/analytics'
const refreshMs = 30_000
/** The service's finalized block moves about every 12 seconds, so the number on screen follows closely. */
const statusRefreshMs = 6_000

function subscribeToSidebarViewport(onChange: () => void) {
  const viewport = window.matchMedia(compactSidebarQuery)
  viewport.addEventListener('change', onChange)
  return () => viewport.removeEventListener('change', onChange)
}

function sidebarViewportIsCompact() {
  return window.matchMedia(compactSidebarQuery).matches
}

function currentPage() {
  const path = currentPath()
  if (path === '/sign') return 'Sign'
  if (path.startsWith('/tx/')) return 'Transaction'
  if (path.startsWith('/address/')) return 'Account'
  if (path === '/account' || path.startsWith('/account/')) return 'My account'
  switch (path) {
    case adminPath:
    case analyticsPath: return 'Admin'
    case '/activity': return 'Activity'
    case '/miners': return 'Miners'
    case '/relayer': return 'Relayer'
    default: return 'Pools'
  }
}

function errorMessage(error: unknown) {
  if (error instanceof BaseError) {
    const revert = error.walk((cause) => cause instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) {
      const known = revert.data && contractErrors[revert.data.errorName]
      if (known || revert.reason) return known ?? revert.reason!
    }
    return error.shortMessage
  }
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

function Dialog({ title, icon, children, close }: { title: string; icon: ReactNode; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = ref.current
    element?.showModal()
    return () => element?.close()
  }, [])

  return (
    <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" onCancel={(event) => { event.preventDefault(); close() }}>
      <div className="dialog-heading">
        <span className="section-icon">{icon}</span>
        <h2 id="dialog-title">{title}</h2>
        <button type="button" className="icon-button" onClick={close} aria-label="Close dialog"><X size={19} /></button>
      </div>
      {children}
    </dialog>
  )
}

function downloadNote(note: string) {
  const url = URL.createObjectURL(new Blob([`${note}\n`], { type: 'text/plain' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'confluxia-withdrawal-note.txt'
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function AppShell({ children, open, showWallet, address, online, page, canAdmin }: {
  children: ReactNode; open: (modal: Modal) => void; showWallet: () => void; address?: string;
  online?: boolean; page: ReturnType<typeof currentPage>; canAdmin: boolean;
}) {
  const compactViewport = useSyncExternalStore(subscribeToSidebarViewport, sidebarViewportIsCompact)
  const [sidebarPreference, setSidebarPreference] = useState<boolean | null>(null)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  useEffect(() => {
    window.scrollTo(0, 0)
    document.title = page + ' · Confluxia'
  }, [page])
  const collapsed = sidebarPreference ?? compactViewport
  const sidebarLabel = collapsed ? 'Expand sidebar' : 'Collapse sidebar'
  const mobileMenuLabel = mobileMenuOpen ? 'Close menu' : 'Open menu'

  const serviceStatus = online === undefined ? 'Checking sync status' : online ? 'Synced' : 'Data delayed or unavailable'
  const PageIcon = { Pools: Layers3, Activity, Miners: Users, Relayer: RadioTower, Admin: ShieldCheck, Sign: FileKey2, Transaction: Box, Account: Wallet, 'My account': Wallet }[page]
  return (
    <div className="app-shell" data-sidebar={collapsed ? 'collapsed' : 'expanded'} data-mobile-menu={mobileMenuOpen ? 'open' : 'closed'}>
      <aside className="sidebar" id="workspace-sidebar">
        <div className="sidebar-header">
          <a className="brand" href="/pools" aria-label="Confluxia home">
            <span className="brand-icon"><img src={orbitLogo} width={34} height={34} alt="" /></span>
            <span className="brand-name">Confluxia</span>
          </a>
          <button type="button" className="icon-button sidebar-toggle sidebar-toggle-desktop" title={sidebarLabel} aria-label={sidebarLabel}
            aria-expanded={!collapsed} aria-controls="workspace-sidebar" onClick={() => setSidebarPreference(!collapsed)}>
            {collapsed ? <PanelLeftOpen size={18} aria-hidden="true" /> : <PanelLeftClose size={18} aria-hidden="true" />}
          </button>
          <button type="button" className="icon-button sidebar-toggle sidebar-toggle-mobile" title={mobileMenuLabel} aria-label={mobileMenuLabel}
            aria-expanded={mobileMenuOpen} aria-controls="workspace-nav" onClick={() => setMobileMenuOpen(!mobileMenuOpen)}>
            {mobileMenuOpen ? <X size={21} aria-hidden="true" /> : <Menu size={21} aria-hidden="true" />}
          </button>
        </div>
        <nav onClick={() => setMobileMenuOpen(false)} className="sidebar-nav" id="workspace-nav" aria-label="Workspace">
          <p className="nav-label">Protocol</p>
          {(['Pools', 'Activity', 'Miners', 'Relayer', 'Admin'] as const).map(label => {
            if (label === 'Admin' && !canAdmin) return null
            const Icon = { Pools: Layers3, Activity, Miners: Users, Relayer: RadioTower, Admin: ShieldCheck }[label]
            return <a key={label} className={`nav-item${page === label ? ' current' : ''}`}
              href={'/' + label.toLowerCase()} aria-current={page === label ? 'page' : undefined}
              title={collapsed ? label : undefined}><Icon size={18} /><span>{label}</span></a>
          })}
          <p className="nav-label resources">Resources</p>
          <button type="button" className="nav-item" title={collapsed ? 'Contracts' : undefined} onClick={() => open('contracts')}><CodeXml size={18} /> <span>Contracts</span></button>
          <button type="button" className="nav-item" title={collapsed ? 'Guide' : undefined} onClick={() => open('guide')}><BookOpen size={18} /> <span>Guide</span></button>
        </nav>
        <div className="sidebar-footer">
          <span className="network-mark"><Network size={17} /></span>
          <div><strong>Bittensor EVM</strong><span>Testnet · Chain {testnet.id}</span></div>
        </div>
      </aside>

      <div className="page">
        <header className="topbar" id="pools">
          <div className="breadcrumb"><PageIcon size={17} /> {page === 'Pools' ? 'Privacy Pools' : page}</div>
          <div className="top-actions">
            <span className="network-badge" title={serviceStatus}>
              <span className={`status-dot ${online === true ? 'online' : online === false ? 'offline' : ''}`} />
              <span><span className="network-name">Bittensor </span>Testnet</span>
              <span className="sr-only">{serviceStatus}</span>
            </span>
            <ThemeToggle />
            <button type="button" className="wallet-button" title={address ? 'My account' : undefined} onClick={showWallet}><Wallet size={17} /> {address ? shortHex(address) : 'Connect Wallet'}</button>
          </div>
        </header>
        {children}
      </div>
    </div>
  )
}

export function App() {
  const client = usePublicClient({ chainId: testnet.id })
  const { address, chainId, status: walletStatus } = useConnection()
  const connect = useConnect()
  const connectors = useConnectors()
  const disconnect = useDisconnect()
  const switchChain = useSwitchChain()
  const write = useWriteContract()
  const queryClient = useQueryClient()
  const route = useSyncExternalStore(subscribeToRoute, currentPage)
  const adminRoute = route === 'Admin'
  // Both admin pages share a title, so the path tells them apart.
  const path = useSyncExternalStore(subscribeToRoute, currentPath)
  const [depositPool, setDepositPool] = useState(pools[0])
  const [tab, setTab] = useState<'Deposit' | 'Withdraw'>('Deposit')
  const [useRelayer, setUseRelayer] = useState(false)
  const [relaying, setRelaying] = useState(false)
  const [modal, setModal] = useState<Modal | null>(null)
  const [note, setNote] = useState<ReturnType<typeof createNote> | null>(null)
  const [saved, setSaved] = useState(false)
  const [noteInput, setNoteInput] = useState('')
  const [recipient, setRecipient] = useState('')
  const [loadError, setLoadError] = useState('')
  const [operation, setOperation] = useState('')
  const [feedback, setFeedback] = useState<{ text: string; error: boolean; action: Action }>()
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [checking, setChecking] = useState<Hash>()
  const [activityFeedback, setActivityFeedback] = useState('')
  const operationLock = useRef(false)
  const withdrawalNoteRef = useRef<HTMLTextAreaElement>(null)
  const withdrawalFormVersion = useRef(0)
  const pendingWithdrawals = useRef(new Map<Hash, number>())
  const withdrawalNote = useMemo(() => {
    try { return parseNote(noteInput) } catch { return undefined }
  }, [noteInput])
  const pool = tab === 'Withdraw' && withdrawalNote ? withdrawalNote.pool : depositPool

  // The backend serves finalized data, which trails a confirmed transaction by a few blocks.
  // Poll faster until it has caught up with this session's latest transaction.
  const [expectedBlock, setExpectedBlock] = useState(0)
  const refreshInterval = (query: { state: { data?: { blockNumber: number } } }) =>
    query.state.data && query.state.data.blockNumber < expectedBlock ? 5_000 : refreshMs

  const network = useQuery({
    queryKey: ['status'], queryFn: ({ signal }) => readStatus(signal), refetchInterval: statusRefreshMs,
  })
  const ready = Boolean(network.data) && !network.isError
  const poolStates = useQuery({
    queryKey: ['pools'], queryFn: ({ signal }) => readPools(signal), refetchInterval: refreshInterval,
  })
  const manager = useQuery({
    queryKey: ['manager'], queryFn: ({ signal }) => readManager(signal), refetchInterval: refreshInterval,
    refetchOnWindowFocus: 'always',
  })
  const adminOwner = ready && address && chainId === testnet.id && !manager.isError &&
    manager.data?.admins.some((admin) => isAddressEqual(admin, address)) ? address : undefined
  const adminPage = adminRoute && Boolean(adminOwner)
  const page = adminRoute && !adminOwner ? 'Pools' : route
  // Visitors who are not admins move to the pools page. Wait until that is known, so that a reload keeps an admin here.
  const notAdmin = adminRoute && !adminOwner && walletStatus !== 'connecting' && walletStatus !== 'reconnecting' &&
    (!address || (ready && Boolean(manager.data) && !manager.isError))
  useEffect(() => {
    if (!notAdmin) return
    // The wallet starts to reconnect just after the first render, which cancels this.
    const timer = window.setTimeout(() => replacePath('/'), 1000)
    return () => window.clearTimeout(timer)
  }, [notAdmin])

  const wrongChain = Boolean(address && chainId !== testnet.id)
  const busy = Boolean(operation) || relaying
  const feeStatusError = manager.isError || network.isError
  const currentFee = feeStatusError ? undefined : manager.data
  const pendingFeeUpdate = currentFee?.pending
  const withdrawalFeeReminder = tab === 'Withdraw' && !pendingFeeUpdate?.expired ? pendingFeeUpdate : undefined
  const mainFeedback = feedback?.action === tab ? feedback : undefined

  function close() {
    if (modal === 'note') {
      setNote(null)
      setSaved(false)
    }
    setModal(null)
  }

  function settleWithdrawal(hash: Hash, succeeded: boolean) {
    const submittedVersion = pendingWithdrawals.current.get(hash)
    pendingWithdrawals.current.delete(hash)
    if (!succeeded || submittedVersion !== withdrawalFormVersion.current) return

    withdrawalFormVersion.current += 1
    setNoteInput('')
    setRecipient('')
    setLoadError('')
  }

  function refreshTransactionData(blockNumber = 0n) {
    setExpectedBlock((block) => Math.max(block, Number(blockNumber)))
    void queryClient.invalidateQueries({ queryKey: ['pools'] })
    void queryClient.invalidateQueries({ queryKey: ['manager'] })
    void queryClient.invalidateQueries({ queryKey: ['relayers'] })
    void queryClient.invalidateQueries({ queryKey: ['my-position'] })
  }

  /** Resolves to true once the transaction is confirmed. */
  async function run(action: Action, amount: string, send: () => Promise<Hash>, onSent?: (hash: Hash) => void) {
    if (!client || operationLock.current) return false
    operationLock.current = true
    setFeedback(undefined)
    let submitted: Hash | undefined
    try {
      const hash = await send()
      submitted = hash
      setTransactions((recent) => [{ hash, action, amount, status: 'Submitted' }, ...recent])
      onSent?.(hash)
      setOperation('Waiting for confirmation…')
      let replacementStatus: 'Cancelled' | 'Replaced' | undefined
      const receipt = await client.waitForTransactionReceipt({
        hash, confirmations: 1, timeout: 60_000,
        onReplaced: ({ reason }) => {
          if (reason === 'cancelled') replacementStatus = 'Cancelled'
          if (reason === 'replaced') replacementStatus = 'Replaced'
        },
      })
      const status = replacementStatus ?? (receipt.status === 'success' ? 'Confirmed' : 'Reverted')
      settleWithdrawal(hash, status === 'Confirmed')
      setTransactions((recent) => recent.map((tx) => tx.hash !== hash ? tx : {
        ...tx, hash: receipt.transactionHash, status,
      }))
      if (status === 'Confirmed') {
        setFeedback({ text: `${action === 'Claim fees' ? 'Fee claim' : action} confirmed.`, error: false, action })
        refreshTransactionData(receipt.blockNumber)
        return true
      } else {
        setFeedback({ text: `Transaction ${status.toLowerCase()}.`, error: true, action })
      }
    } catch (error) {
      setFeedback({ text: submitted ? 'Transaction submitted. Check its status in Activity.' : errorMessage(error), error: !submitted, action })
    } finally {
      operationLock.current = false
      setOperation('')
    }
    return false
  }

  async function sendRelayerCall(call: RelayerCall, detail: string) {
    if (!client || !address || wrongChain || operationLock.current) return false
    setOperation('Checking transaction…')
    return run(relayerActions[call.functionName], detail, async () => {
      const { request } = await client.simulateContract({ ...call, account: address })
      setOperation('Confirm transaction in wallet…')
      return write.mutateAsync({ ...request, chainId: testnet.id })
    })
  }

  async function checkTransaction(tx: Transaction) {
    if (!client || checking) return
    setChecking(tx.hash)
    setActivityFeedback('')
    try {
      const receipt = await client.getTransactionReceipt({ hash: tx.hash })
      settleWithdrawal(tx.hash, receipt.status === 'success')
      setTransactions((recent) => recent.map((entry) => entry.hash === tx.hash
        ? { ...entry, status: receipt.status === 'success' ? 'Confirmed' : 'Reverted' }
        : entry))
      refreshTransactionData(receipt.blockNumber)
    } catch {
      setActivityFeedback(`The RPC has no confirmed receipt for ${shortHex(tx.hash)} yet.`)
    } finally {
      setChecking(undefined)
    }
  }

  async function deposit() {
    if (!client || !address || wrongChain || !note || !saved || operationLock.current) return
    const pending = note
    setOperation('Preparing deposit…')
    await run('Deposit', `${pending.pool.amount} TAO`, async () => {
      const commitment = await hashCommitment(pending.preimage)
      const { request } = await client.simulateContract({
        address: pending.pool.address, abi: poolAbi, functionName: 'deposit', args: [commitment],
        account: address, value: pending.pool.value,
      })
      setOperation('Confirm deposit in wallet…')
      return write.mutateAsync({ ...request, chainId: testnet.id })
    }, close)
  }

  async function withdraw() {
    if (!client || !address || wrongChain || operationLock.current) return
    try {
      const { pool: notePool, preimage } = withdrawalNote ?? parseNote(noteInput)
      if (!isAddress(recipient.trim()) || getAddress(recipient.trim()) === zeroAddress) throw new Error('Enter a valid, nonzero EVM recipient address.')
      const to = getAddress(recipient.trim())
      const submittedVersion = withdrawalFormVersion.current
      await run('Withdraw', `${notePool.amount} TAO`, async () => {
        if (!address) throw new Error('Connect a wallet.')
        const args = await prepareWithdrawal(notePool, preimage, to, setOperation)
        setOperation('Checking withdrawal on testnet…')
        const { request } = await client.simulateContract({ address: notePool.address, abi: poolAbi, functionName: 'withdraw', args, account: address })
        setOperation('Confirm withdrawal in wallet…')
        return write.mutateAsync({ ...request, chainId: testnet.id })
      }, (hash) => {
        pendingWithdrawals.current.set(hash, submittedVersion)
      })
    } catch (error) {
      setFeedback({ text: errorMessage(error), error: true, action: 'Withdraw' })
    }
  }

  async function claimFees() {
    if (!adminPage || !client || !address || wrongChain || operationLock.current || !manager.data?.accrued) return
    setOperation('Preparing fee claim…')
    await run('Claim fees', `${formatTao(manager.data.accrued)} TAO`, async () => {
      const { request } = await client.simulateContract({ ...feeManager, functionName: 'claimProtocolFees', account: address })
      setOperation('Confirm fee claim in wallet…')
      return write.mutateAsync({ ...request, chainId: testnet.id })
    })
  }

  async function updateProtocol(call: FeeManagerCall) {
    if (!client || !address || wrongChain || !ready || operationLock.current) return
    if (!adminPage) return
    if (call.functionName === 'executeWithdrawalFeeUpdate' && !pendingFeeUpdate?.ready) return

    const argument = call.functionName === 'grantRole' || call.functionName === 'revokeRole' ? call.args[1] : call.args[0]
    const detail = typeof argument === 'bigint' ? `${argument} seconds` : typeof argument === 'number' ? formatFeeBps(argument)
      : argument ? shortHex(argument) : ''
    setOperation('Checking transaction…')
    await run(feeManagerActions[call.functionName], detail, async () => {
      const { request } = await client.simulateContract({ ...feeManager, ...call, account: address })
      setOperation('Confirm transaction in wallet…')
      return write.mutateAsync({ ...request, chainId: testnet.id })
    })
  }

  async function switchNetwork() {
    await switchChain.mutateAsync({ chainId: testnet.id }).catch(() => undefined)
  }

  function openWithdrawal() {
    setUseRelayer(false)
    if (tab !== 'Withdraw') {
      setTab('Withdraw')
      setFeedback(undefined)
    }
    window.requestAnimationFrame(() => withdrawalNoteRef.current?.focus())
  }

  function updateNote(value: string) {
    withdrawalFormVersion.current += 1
    setNoteInput(value)
    setLoadError('')
  }

  const actionLabel = operation ? operation : !address ? 'Connect Wallet' : wrongChain ? 'Switch to Bittensor Testnet' : tab === 'Deposit' ? 'Create Deposit Note' : 'Generate Proof & Withdraw'
  const mainAction = !address ? () => setModal('wallet') : wrongChain ? switchNetwork : tab === 'Deposit' ? () => {
    try {
      setFeedback(undefined)
      setNote(createNote(depositPool))
      setSaved(false)
      setModal('note')
    } catch (error) {
      setFeedback({ text: errorMessage(error), error: true, action: 'Deposit' })
    }
  } : withdraw

  const poolState = poolStates.isError || network.isError ? undefined : findPool(poolStates.data, pool)
  const poolBalance = poolState?.balance
  const statsUnavailable = network.isError || poolStates.isError || (poolStates.isSuccess && poolBalance === undefined)
  const missingStat = <span className="missing-stat">{statsUnavailable ? 'Unavailable' : 'Loading…'}</span>
  const feeRateLabel = feeStatusError ? 'Unavailable' : currentFee ? formatFeeBps(currentFee.rate) : 'Loading…'
  const relayerFeedback = feedback && Object.values<string>(relayerActions).includes(feedback.action) ? feedback : undefined
  const adminFeedback = feedback?.action === 'Deposit' || feedback?.action === 'Withdraw' || relayerFeedback ? undefined : feedback

  const withdrawFields = (
    <div className="withdraw-fields">
      <label htmlFor="withdraw-note">Withdrawal note</label>
      <textarea id="withdraw-note" ref={withdrawalNoteRef} rows={2} spellCheck={false} autoComplete="off" placeholder={`confluxia-v1:${testnet.id}:…`}
        value={noteInput} disabled={busy} onChange={(event) => updateNote(event.target.value)} />
      <label className="file-label"><FileKey2 size={15} /> Load note file
        <input type="file" accept=".txt,text/plain" className="sr-only" disabled={busy} onChange={async (event) => {
          const file = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (!file) return
          const version = withdrawalFormVersion.current
          try {
            if (file.size > 1024) throw new Error('Choose a Confluxia note text file.')
            const text = (await file.text()).trim()
            if (version !== withdrawalFormVersion.current) return
            parseNote(text)
            updateNote(text)
          } catch (error) {
            if (version === withdrawalFormVersion.current) setLoadError(errorMessage(error))
          }
        }} />
      </label>
      {loadError && <p className="feedback error" role="alert">{loadError}</p>}
      <label htmlFor="recipient">Recipient address</label>
      <input id="recipient" spellCheck={false} autoComplete="off" placeholder="0x…" value={recipient}
        disabled={busy} onChange={(event) => {
          withdrawalFormVersion.current += 1
          setRecipient(event.target.value)
        }} />
      <label className="checkbox-label relay-choice">
        <RadioTower size={19} aria-hidden="true" />
        <span><strong>Use a relayer</strong><small>Withdraw without connecting a wallet or paying gas directly.</small></span>
        <input type="checkbox" checked={useRelayer} disabled={busy} onChange={(event) => setUseRelayer(event.target.checked)} />
      </label>
      {!withdrawalFeeReminder && <p className="inline-fee">Protocol withdrawal fee <strong>{feeRateLabel}</strong></p>}
    </div>
  )
  const formActions = <>
    <div className="note-banner"><LockKeyhole size={17} /><p>{tab === 'Deposit'
      ? <><strong>Keep your note private</strong>Anyone with the note can withdraw your TAO.</>
      : <><strong>Your note stays in this browser</strong>Your browser generates the proof locally. Your signing wallet pays gas.</>}</p></div>
    {withdrawalFeeReminder && <p className="withdrawal-fee-reminder" id="withdrawal-fee-reminder">
      Current fee {feeRateLabel} · Scheduled fee {formatFeeBps(withdrawalFeeReminder.rate)}. The fee is determined when your withdrawal executes on-chain.
    </p>}
    <button type="button" className="primary-button action-button" onClick={() => void mainAction()}
      aria-describedby={withdrawalFeeReminder ? 'withdrawal-fee-reminder' : undefined}
      disabled={busy || switchChain.isPending || (Boolean(address) && !wrongChain && (!network.data || network.isError))}>
      {!address ? <Wallet size={18} /> : tab === 'Deposit' ? <ArrowDownToLine size={18} /> : <ArrowUpFromLine size={18} />}{actionLabel}
    </button>
    {mainFeedback && <p className={`feedback ${mainFeedback.error ? 'error' : ''}`} role={mainFeedback.error ? 'alert' : 'status'}>{mainFeedback.text}</p>}
    {wrongChain && switchChain.error && <p className="feedback error" role="alert">{errorMessage(switchChain.error)}</p>}
    {network.data && !network.data.synced && !network.isError && <p className="feedback" role="status">Pool data is behind the chain. New activity may take longer to appear.</p>}
    {network.isError && <p className="feedback error" role="alert">{errorMessage(network.error)}</p>}
  </>

  const sessionActivity = (
    <section className="panel activity-panel" aria-labelledby="activity-title">
      <div className="panel-heading activity-heading">
        <span className="section-icon"><Activity size={19} /></span>
        <div><h2 id="activity-title">Your Activity</h2><p>Transactions submitted in this session</p></div>
      </div>
      {transactions.length > 0 ? (
        <ul className="tx-list">
          {transactions.map((tx) => <li key={tx.hash}>
            <div><strong>{tx.action}</strong>{tx.amount && <small>{tx.amount}</small>}</div>
            <div className="tx-hash"><TxLink hash={tx.hash} /><CopyButton value={tx.hash} label="Copy transaction hash" /></div>
            {tx.status === 'Submitted' ? <button className="text-button" title="Check transaction status" onClick={() => void checkTransaction(tx)} disabled={Boolean(checking)}>{checking === tx.hash ? 'Checking…' : 'Submitted · Check'}</button>
              : <span className={`tx-status ${tx.status.toLowerCase()}`}>{tx.status}</span>}
          </li>)}
        </ul>
      ) : (
        <div className="activity-empty"><Clock3 size={18} /><span>No transactions yet</span></div>
      )}
      {activityFeedback && <p className="feedback activity-feedback" role="status">{activityFeedback}</p>}
    </section>
  )

  return (
    <AppShell open={setModal} address={address} showWallet={() => {
      if (address) return navigate('/account')
      connect.reset()
      setModal('wallet')
    }} canAdmin={Boolean(adminOwner)} page={page}
      online={network.isError ? false : network.data?.synced}>
      <main className="page-content">
        {page === 'My account' ? <AccountPage address={address} wrongChain={wrongChain} manager={manager.data}
          switchNetwork={() => void switchNetwork()} switching={switchChain.isPending}
          switchError={switchChain.error ? errorMessage(switchChain.error) : undefined} disconnect={() => disconnect.mutate({})}
          session={sessionActivity} relayer={{ send: sendRelayerCall, operation, feedback: relayerFeedback }}
          connect={() => { connect.reset(); setModal('wallet') }} /> : page === 'Account' || page === 'Transaction' ? <ExplorerPage /> : page === 'Sign' ? <SignPage address={address}
          connect={() => { connect.reset(); setModal('wallet') }} /> : page === 'Activity' ? <>
          <WorkspaceHeader title="Activity" description="Track pool volume and filter network transactions." />
          <PoolInsights />
        </> : page === 'Relayer' ? <RelayerPage /> : page === 'Miners' ? <MinersPage /> : adminRoute && adminOwner ? (path === analyticsPath ? <AnalyticsPage key={adminOwner} owner={adminOwner} /> : (
          <AdminPage key={adminOwner} owner={adminOwner} manager={manager.data} unavailable={feeStatusError} feeRateLabel={feeRateLabel} operation={operation}
            feedback={adminFeedback} update={updateProtocol} claim={claimFees} />
        )) : <>
        {currentFee?.pending && <ScheduledFeeBanner rate={currentFee.rate} pending={currentFee.pending}
          busy={busy || switchChain.isPending} openWithdrawal={openWithdrawal} />}
        <PoolHero openGuide={() => setModal('guide')} />

        <div className="workspace-grid" data-action={tab}>
          <section className="panel transaction-panel" aria-label="Pool transaction">
            <div className="transaction-tabs" role="group" aria-label="Transaction type">
              {(['Deposit', 'Withdraw'] as const).map((item) => {
                const Icon = item === 'Deposit' ? ArrowDownToLine : ArrowUpFromLine
                return <button key={item} type="button" aria-pressed={tab === item} onClick={() => { setTab(item); setFeedback(undefined) }} disabled={busy}><Icon size={17} /> {item}</button>
              })}
            </div>

            {tab === 'Deposit' ? (
              <>
                <h2 className="amount-heading" id="amount-title">Select deposit amount</h2>
                <div className="denominations" role="group" aria-labelledby="amount-title"
                  style={{ gridTemplateColumns: `repeat(${pools.length}, minmax(0, 1fr))` }}>
                  {pools.map((option) => (
                    <button type="button" className="denomination" key={option.amount} aria-pressed={pool.address === option.address}
                      disabled={busy} onClick={() => { setDepositPool(option); setFeedback(undefined) }}>
                      {pool.address === option.address && <Check className="amount-check" size={15} strokeWidth={3} aria-hidden="true" />}
                      <span>{Number(option.amount).toLocaleString('en-US')}</span><small>TAO</small>
                    </button>
                  ))}
                </div>
              </>
            ) : withdrawFields}

            {tab === 'Withdraw' && useRelayer ? <>
              {withdrawalFeeReminder && <p className="withdrawal-fee-reminder">
                Current fee {feeRateLabel} · Scheduled fee {formatFeeBps(withdrawalFeeReminder.rate)}. The fee is determined when your withdrawal executes on-chain.
              </p>}
              <RelayedWithdrawal noteInput={noteInput} recipient={recipient} busy={busy} onBusy={setRelaying} done={() => {
                setNoteInput('')
                setRecipient('')
                void queryClient.invalidateQueries({ queryKey: ['pools'] })
              }} />
            </> : formActions}
          </section>

          <section className="panel details-panel" aria-labelledby="pool-title">
            <div className="overview-heading">
              <Layers3 size={20} aria-hidden="true" />
              <h2 id="pool-title">Pool overview</h2>
              <span className="pool-tag">{Number(pool.amount).toLocaleString('en-US')} TAO</span>
            </div>
            <dl className="metrics" aria-live="polite">
              <div>
                <dt>Pool balance</dt>
                <dd>{poolBalance === undefined ? missingStat : <>{formatTao(poolBalance)} <small>TAO</small></>}</dd>
              </div>
              <div>
                <dt>Total deposits</dt>
                <dd>{poolState ? poolState.deposits.toLocaleString('en-US') : missingStat}</dd>
              </div>
            </dl>
            <dl className="pool-rows">
              <div>
                <dt id="protocol-fee-title"><CirclePercent size={17} />Withdrawal fee</dt>
                <dd><output aria-labelledby="protocol-fee-title">{feeRateLabel}</output>
                  {pendingFeeUpdate?.ready && <small>{formatFeeBps(pendingFeeUpdate.rate)} pending activation</small>}
                </dd>
              </div>
              <div>
                <dt><CodeXml size={17} />Pool contract</dt>
                <dd>
                  <AddressLink address={pool.address} />
                  <CopyButton key={pool.address} value={pool.address} label="Copy pool address" />
                </dd>
              </div>
            </dl>
            {statsUnavailable || manager.isError ? (
              <button type="button" className="overview-action"
                disabled={network.isFetching || poolStates.isFetching || manager.isFetching}
                onClick={() => { void network.refetch(); void poolStates.refetch(); void manager.refetch() }}>
                <RefreshCw size={16} /> Retry loading pool data
              </button>
            ) : (
              <a className="overview-action" href="/activity">
                <Activity size={17} /> View network activity <ArrowRight size={16} />
              </a>
            )}
          </section>
        </div>
        </>}

        <footer className="page-footer">
          <span><Radio size={15} /> Testnet transactions use test TAO.</span>
          {ready && <span><Box size={14} /> Finalized block #{network.data!.blockNumber.toLocaleString('en-US')}</span>}
        </footer>
      </main>

      {modal === 'wallet' && !address && <Dialog icon={<Wallet size={19} aria-hidden="true" />} title="Connect Wallet" close={close}>
        <p>Choose an EVM wallet installed in this browser.</p>
        <div className="wallet-options">
          {connectors.filter(({ id }) => connectors.length === 1 || id !== 'injected').map((connector) => (
            <button type="button" className="secondary-button" key={connector.uid} disabled={connect.isPending} onClick={async () => {
              try { await connect.mutateAsync({ connector }); close() } catch { /* Wagmi exposes the error below. */ }
            }}><Wallet size={18} /> {connect.isPending ? 'Connecting…' : connector.name === 'Injected' ? 'Browser Wallet' : connector.name}</button>
          ))}
        </div>
        {connect.error && <p className="feedback error" role="alert">{errorMessage(connect.error)}</p>}
      </Dialog>}

      {modal === 'note' && note && <Dialog icon={<FileKey2 size={19} aria-hidden="true" />} title="Save your withdrawal note" close={close}>
        <p>Keep this note somewhere private. It is the only way to withdraw this {note.pool.amount} TAO deposit.</p>
        <div className="note-value"><code>{note.text}</code><CopyButton value={note.text} label="Copy withdrawal note" /></div>
        <button className="secondary-button" type="button" onClick={() => downloadNote(note.text)}><Download size={16} /> Download note</button>
        <label className="checkbox-label"><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} /> I saved my note</label>
        <button className="primary-button action-button" type="button" disabled={!saved || busy || !address || wrongChain} onClick={() => void deposit()}>{operation || 'Confirm Deposit'}</button>
        {mainFeedback && <p className={`feedback ${mainFeedback.error ? 'error' : ''}`} role="status">{mainFeedback.text}</p>}
      </Dialog>}

      {modal === 'contracts' && <Dialog icon={<CodeXml size={19} aria-hidden="true" />} title="Testnet Contracts" close={close}>
        <p>Bittensor EVM Testnet · Chain {testnet.id}</p>
        <div className="contract-registry">
          {[...allPools.map((entry) => [`${entry.amount} TAO pool${'retired' in entry && entry.retired ? ' (retired)' : ''}`, entry.address]), ['Groth16 verifier', protocol.verifier], ['MiMC hasher', protocol.hasher], ['Confluxia Fee Manager', protocol.feeManager], ['Upgrade timelock', protocol.timelock]].map(([label, contract]) => (
            <div className="contract-row" key={contract}><div><strong>{label}</strong><AddressLink address={contract} full /></div><CopyButton value={contract} label={`Copy ${label} address`} /></div>
          ))}
        </div>
        <h3>Platform fees</h3>
        <dl className="fee-list">
          <div><dt>Withdrawal rate</dt><dd>{feeRateLabel}</dd></div>
          {manager.data && <>
            <div><dt>Accrued</dt><dd>{formatTao(manager.data.accrued)} TAO</dd></div>
            <div><dt>Treasury</dt><dd><AddressLink address={manager.data.treasury} /> <CopyButton value={manager.data.treasury} label="Copy treasury address" /></dd></div>
          </>}
        </dl>
        {!manager.data && <p>{manager.isError || network.isError ? 'Treasury data is unavailable.' : 'Loading treasury data…'}</p>}
      </Dialog>}

      {modal === 'guide' && <Dialog icon={<BookOpen size={19} aria-hidden="true" />} title="How it works" close={close}>
        <ol className="guide-steps">
          <li><span className="section-icon"><ArrowDownToLine size={18} /></span><div><strong>Choose a pool and deposit</strong><p>Connect a funded EVM wallet on Bittensor Testnet and select a TAO denomination.</p></div></li>
          <li><span className="section-icon"><FileKey2 size={18} /></span><div><strong>Save the private note</strong><p>Download or copy it before confirming the deposit. Anyone with this note can withdraw the funds.</p></div></li>
          <li><span className="section-icon"><ArrowUpFromLine size={18} /></span><div><strong>Withdraw to an EVM address</strong><p>Enter the note and a recipient. Your browser generates the proof. Sign with your wallet and pay gas, or use a relayer for a fee. The protocol may also deduct a withdrawal fee.</p></div></li>
          <li><span className="section-icon"><Box size={18} /></span><div><strong>On-chain visibility</strong><p>The deposit sender, withdrawal sender and recipient are public. Using the deposit wallet to sign the withdrawal can link both transactions.</p></div></li>
        </ol>
      </Dialog>}
    </AppShell>
  )
}
