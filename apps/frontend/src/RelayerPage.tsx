import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Link2, RadioTower, TriangleAlert } from 'lucide-react'
import { formatUnits, parseAbi, parseUnits, type Abi, type Address } from 'viem'
import { usePublicClient } from 'wagmi'
import { formatTao, protocol, testnet } from './contracts'
import { post, useWalletReport, type Challenge } from './MinerReport'
import { WorkspaceHeader } from './ProtocolHeader'
import { useRelayInfo } from './relayInfo'
import { RelayersPanel, alpha, capacity } from './RelayersPanel'
import { RelayerGuide } from './RelayerGuide'

export const relayerActions = {
  approve: 'Approve alpha', stake: 'Stake alpha', requestExit: 'Request exit', exit: 'Exit', redeemTao: 'Redeem TAO',
} as const
export type RelayerCall = {
  address: Address; abi: Abi; functionName: keyof typeof relayerActions; args: readonly unknown[]
}
/** Resolves to true once the transaction is confirmed. */
type Send = (call: RelayerCall, detail: string) => Promise<boolean>

const stakingPrecompile: Address = '0x0000000000000000000000000000000000000805'
const mappingPrecompile: Address = '0x000000000000000000000000000000000000080c'
const stakingAbi = parseAbi([
  'function approve(address spender, uint256 netuid, uint256 amount)',
  'function getStake(bytes32 hotkey, bytes32 coldkey, uint256 netuid) view returns (uint256)',
])
const mappingAbi = parseAbi(['function addressMapping(address) view returns (bytes32)'])
const managerAbi = parseAbi([
  'function stake(uint64 amount, uint256 minShares)',
  'function requestExit()',
  'function exit()',
  'function redeemTao(uint256 minAmount)',
  'function NETUID() view returns (uint16)',
  'function delegate() view returns (bytes32)',
  'function totalShares() view returns (uint256)',
  'function balance() view returns (uint256)',
  'function shares(address) view returns (uint256)',
  'function alpha(address) view returns (uint256)',
  'function capacity(address) view returns (uint256)',
  'function unlockAt(address) view returns (uint256)',
  'function frozen(address) view returns (bytes32)',
  'function claimableTao(address) view returns (uint256)',
  'function windingDown() view returns (bool)',
  'error InvalidPosition()',
  'error InsufficientShares()',
  'error ExitLocked()',
  'error StakingDisabled()',
  'error CustodyLost()',
  'error CustodyIntact()',
  'error InvalidStakeTransfer()',
  'error BelowMinimum(uint256 amount)',
])
const manager = { address: protocol.feeManager, abi: managerAbi } as const
/** The contract's VIRTUAL_SHARES, used to price a stake the way the contract does. */
const virtualShares = 10n ** 9n

function usePosition(address: Address) {
  const client = usePublicClient({ chainId: testnet.id })
  return useQuery({
    queryKey: ['my-position', address], enabled: Boolean(client), refetchInterval: 30_000,
    queryFn: async () => {
      const read = <T,>(functionName: string, args: unknown[] = []) =>
        client!.readContract({ ...manager, functionName, args } as never) as Promise<T>
      const [netuid, delegate, shares, staked, capacityWei, unlockAt, frozen, claimable, windingDown, block] = await Promise.all([
        read<number>('NETUID'), read<`0x${string}`>('delegate'), read<bigint>('shares', [address]),
        read<bigint>('alpha', [address]), read<bigint>('capacity', [address]), read<bigint>('unlockAt', [address]),
        read<`0x${string}`>('frozen', [address]), read<bigint>('claimableTao', [address]), read<boolean>('windingDown'),
        client!.getBlock(),
      ])
      const coldkey = await client!.readContract({ address: mappingPrecompile, abi: mappingAbi, functionName: 'addressMapping', args: [address] })
      const free = await client!.readContract({ address: stakingPrecompile, abi: stakingAbi, functionName: 'getStake', args: [delegate, coldkey, BigInt(netuid)] })
      return {
        netuid, shares, staked, capacityWei, unlockAt, claimable, windingDown, free,
        frozen: BigInt(frozen) !== 0n,
        // The contract compares with the block's time, not the visitor's clock.
        unlocked: unlockAt !== 0n && block.timestamp >= unlockAt,
      }
    },
  })
}

type Feedback = { action: string; text: string; error: boolean }

function StakePanel({ address, send, operation, feedback }: {
  address: Address; send: Send; operation: string; feedback?: Feedback
}) {
  const client = usePublicClient({ chainId: testnet.id })
  const position = usePosition(address)
  const [amount, setAmount] = useState('')
  const [invalid, setInvalid] = useState('')
  const busy = Boolean(operation)
  const data = position.data

  if (position.isError) return <p className="feedback error" role="alert">Could not read your position.
    {' '}<button type="button" className="text-button" onClick={() => void position.refetch()}>Retry</button></p>
  if (!data) return <p className="index-note" role="status">Loading your position…</p>

  const { netuid } = data
  const exiting = data.unlockAt !== 0n

  async function stake(event: React.FormEvent) {
    event.preventDefault()
    setInvalid('')
    let rao: bigint
    try { rao = parseUnits(amount.trim(), 9) } catch { rao = 0n }
    if (rao <= 0n || rao > data!.free) return setInvalid('Enter an amount up to your available alpha.')
    if (!await send({ address: stakingPrecompile, abi: stakingAbi, functionName: 'approve', args: [protocol.feeManager, BigInt(netuid), rao] }, `${amount} alpha`)) return
    const [total, held] = await Promise.all([
      client!.readContract({ ...manager, functionName: 'totalShares' }),
      client!.readContract({ ...manager, functionName: 'balance' }),
    ])
    // Accept up to 1% fewer shares than the current price gives.
    const minShares = rao * (total + virtualShares) / (held + 1n) * 99n / 100n
    if (await send({ ...manager, functionName: 'stake', args: [rao, minShares] }, `${amount} alpha`)) setAmount('')
  }

  // Show the result next to the button that caused it. Once the exit section is gone, it takes the stake form's place.
  const inExit = data.shares > 0n && feedback !== undefined
    && feedback.action !== relayerActions.approve && feedback.action !== relayerActions.stake
  const note = feedback && <p className={`feedback ${feedback.error ? 'error' : ''}`} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>

  return <>
    <div className="volume-metrics">{[
      ['Alpha staked', alpha(String(data.staked))],
      ['Relay capacity', capacity(String(data.capacityWei)) + ' TAO'],
      ['Available to stake', alpha(String(data.free)) + ' alpha'],
      ['Status', data.frozen ? 'Frozen' : data.unlocked ? 'Ready to exit' : exiting
        ? 'Exit on ' + new Date(Number(data.unlockAt) * 1000).toLocaleString() : data.shares ? 'Staked' : 'Not staked'],
    ].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
    {data.frozen && <p className="feedback error" role="alert">This position is frozen. It cannot change until an admin resolves it or the freeze expires.</p>}
    {data.windingDown && <p className="index-note" role="status">Staking is closed for good.</p>}
    {!exiting && !data.frozen && !data.windingDown && <form className="admin-form" onSubmit={(event) => void stake(event)}>
      <label htmlFor="stake-amount">Alpha to stake</label>
      <input id="stake-amount" inputMode="decimal" autoComplete="off" required value={amount} disabled={busy}
        onChange={(event) => { setAmount(event.target.value); setInvalid('') }} />
      <small>Uses your SN{netuid} alpha staked to the delegate hotkey. You confirm two transactions: approve, then stake.</small>
      {data.free > 0n && <button type="button" className="text-button" disabled={busy} onClick={() => setAmount(formatUnits(data.free, 9))}>Use all</button>}
      {invalid && <p className="feedback error" role="alert">{invalid}</p>}
      <button type="submit" className="primary-button" disabled={busy || !amount}>{operation || 'Stake as relayer'}</button>
    </form>}
    {!inExit && note}
    {data.shares > 0n && <div className="admin-form">
      <h3 className="report-title">Stop relaying</h3>
      <small>Stop <code>confluxia-relayer</code> first. Request an exit, wait for the delay, then exit to get your whole stake back.</small>
      <div className="admin-buttons">
        {!exiting && <button type="button" className="secondary-button" disabled={busy || data.frozen}
          onClick={() => void send({ ...manager, functionName: 'requestExit', args: [] }, '')}>Request exit</button>}
        {exiting && <button type="button" className="secondary-button" disabled={busy || data.frozen || !data.unlocked}
          onClick={() => void send({ ...manager, functionName: 'exit', args: [] }, `${alpha(String(data.staked))} alpha`)}>Exit and withdraw alpha</button>}
        {data.claimable > 0n && <button type="button" className="secondary-button" disabled={busy || data.frozen || !data.unlocked}
          onClick={() => void send({ ...manager, functionName: 'redeemTao', args: [data.claimable - data.claimable % 10n ** 9n] }, `${formatTao(data.claimable)} TAO`)}>Redeem TAO</button>}
      </div>
      {data.claimable > 0n && <small>You have a claim on {formatTao(data.claimable)} TAO. It can be redeemed once the contract's alpha was converted to TAO. Exiting with alpha gives it up.</small>}
      {inExit && note}
    </div>}
  </>
}

/** Turning relaying on or off is signed by the miner's hotkey, which the browser does not hold. */
function RelaySwitch({ hotkey, enabled, done }: { hotkey: string; enabled: boolean; done: () => Promise<void> }) {
  const [challenge, setChallenge] = useState<Challenge & { enable: boolean }>()
  const [signature, setSignature] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const action = enabled ? 'disable' : 'enable'

  async function run(step: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await step() } catch (e) { setError(e instanceof Error ? e.message : 'Request failed.') } finally { setBusy(false) }
  }
  const start = () => run(async () => {
    const issued = await post<Challenge>('auth/challenge', { hotkey, purpose: `${action}_relayer` })
    setSignature('')
    setChallenge({ ...issued, enable: !enabled })
  })
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const value = signature.trim()
      await post(`miner/relayer/${challenge!.enable ? 'enable' : 'disable'}`, {
        challenge_id: challenge!.challenge_id, hotkey_signature: value.startsWith('0x') ? value : '0x' + value,
      })
      setChallenge(undefined)
      await done()
    })
  }

  return <div className="admin-form">
    <p>Relaying is <strong>{enabled ? 'on' : 'off'}</strong> for this miner.</p>
    {!challenge ? <button type="button" className="secondary-button" disabled={busy} onClick={() => void start()}>
      {enabled ? 'Turn relaying off' : 'Turn relaying on'}</button> : <form className="admin-form" onSubmit={submit}>
      <small>Sign this exact message with your sr25519 hotkey outside the browser, within five minutes. Never paste a key here.</small>
      <pre className="challenge">{challenge.message}</pre>
      <button type="button" className="text-button" onClick={() => void navigator.clipboard?.writeText(challenge.message)}>Copy message</button>
      <label htmlFor="hotkey-signature">Hotkey signature</label>
      <input id="hotkey-signature" spellCheck={false} autoComplete="off" placeholder="0x…" required value={signature}
        onChange={(event) => setSignature(event.target.value)} />
      <div className="admin-buttons">
        <button type="submit" className="primary-button" disabled={busy || !signature.trim()}>Submit</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => { setChallenge(undefined); setError('') }}>Cancel</button>
      </div>
    </form>}
    <small>The miner CLI does the same with <code>confluxia {action}-relayer</code>.</small>
    {error && <p className="feedback error" role="alert">{error}</p>}
  </div>
}

function LinkPanel({ address }: { address: Address }) {
  const { result, busy, restoring, error, verify, refresh } = useWalletReport(address)
  const queryClient = useQueryClient()
  const operator = result?.operators?.find(({ evm_address }) => evm_address.toLowerCase() === address.toLowerCase())

  if (restoring) return <p className="index-note" role="status">Checking the link…</p>
  return <>
    {error && <p className="feedback error" role="alert">{error}</p>}
    {!result && <div className="admin-form">
      <p>Sign a message with this wallet to see which miner hotkey it is linked to. It costs no gas.</p>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void verify()}>
        {busy ? 'Waiting for signature…' : 'Check link'}</button>
    </div>}
    {result && !result.registered && <div className="admin-form">
      <p className="feedback error" role="alert">{result.linked
        ? <>The linked hotkey <code>{result.hotkey}</code> is not registered on the subnet.</>
        : 'This wallet is not linked to a miner hotkey.'}</p>
      <small>Register your hotkey, then run <code>confluxia link --evm {address}</code> in the miner CLI.</small>
      <button type="button" className="text-button" onClick={() => void refresh()}>Check again</button>
    </div>}
    {result?.registered && result.hotkey && <>
      <p className="index-note">Linked to hotkey <code>{result.hotkey}</code>
        {operator?.paused && ' · This relayer is paused'}
        {operator?.last_poll && ` · Relayer last seen ${new Date(operator.last_poll).toLocaleString()}`}</p>
      <RelaySwitch hotkey={result.hotkey} enabled={Boolean(result.relayer_enabled)} done={async () => {
        await refresh()
        await queryClient.invalidateQueries({ queryKey: ['relayers'] })
      }} />
    </>}
  </>
}

/** The guide and the controls for the connected wallet's own relayer. Shown on the account page. */
export function RelayerManagement({ address, wrongChain, switchNetwork, send, operation, feedback }: {
  address: Address; wrongChain: boolean; switchNetwork: () => void
  send: Send; operation: string; feedback?: Feedback
}) {
  const panel = (icon: React.ReactNode, title: string, text: string, children: React.ReactNode) =>
    <section className="panel leaderboard">
      <div className="panel-heading activity-heading">
        <span className="section-icon">{icon}</span>
        <div><h2>{title}</h2><p>{text}</p></div>
      </div>
      <div className="admin-card">{children}</div>
    </section>

  return <>
    <RelayerGuide address={address} />
    {panel(<Link2 size={19} />, 'Link and opt in', 'A relayer belongs to a registered miner hotkey.',
      <LinkPanel key={address} address={address} />)}
    {panel(<RadioTower size={19} />, 'Stake', 'Your staked alpha is the collateral that limits what you can relay.',
      wrongChain ? <button type="button" className="primary-button" onClick={switchNetwork}>Switch to Bittensor Testnet</button>
        : <StakePanel key={address} address={address} send={send} operation={operation} feedback={feedback} />)}
  </>
}

export function RelayerPage() {
  const info = useRelayInfo().data
  // Miners can only relay once an admin has switched to public mode and left relaying on.
  const unsupported = info && !(info.mode === 'public' && info.open)

  return <>
    <WorkspaceHeader title="Relayer" description="Relayers submit withdrawals and pay gas on behalf of pool users." />
    {unsupported && <section className="scheduled-fee-banner" role="alert">
      <span className="section-icon"><TriangleAlert size={19} aria-hidden="true" /></span>
      <div className="scheduled-fee-copy">
        <h2>Public relaying is unavailable</h2>
        <p>You cannot receive relay jobs at the moment.</p>
      </div>
    </section>}
    <p className="page-action"><a className="primary-button" href="/account/relayer">Become a relayer <ArrowRight size={16} /></a></p>
    <RelayersPanel />
  </>
}
