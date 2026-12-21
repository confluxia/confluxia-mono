import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Route } from 'lucide-react'
import type { Address } from 'viem'
import { readManager } from './api'
import { pools, relayNetuid, testnet } from './contracts'
import { AddressLink } from './Links'
import { useSubtensorAddress } from './ss58'

const network = testnet.id === 964 ? 'finney' : 'test'

function Command({ children }: { children: string }) {
  const [copied, setCopied] = useState(false)
  return <div className="guide-command">
    <pre className="challenge">{children}</pre>
    <button type="button" className="text-button" onClick={() => void navigator.clipboard?.writeText(children).then(() => setCopied(true))}>
      {copied ? 'Copied' : 'Copy'}</button>
  </div>
}

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return <li><span className="section-icon">{number}</span><div><strong>{title}</strong>{children}</div></li>
}

/** The way from TAO or alpha held on Subtensor to a working relayer. */
export function RelayerGuide({ address }: { address?: Address }) {
  const [holding, setHolding] = useState<'tao' | 'alpha'>('tao')
  const manager = useQuery({ queryKey: ['manager'], queryFn: ({ signal }) => readManager(signal) })
  // Stake only counts if it is on the manager's delegate hotkey.
  const delegate = manager.data?.delegate || 'DELEGATE_HOTKEY'
  const evm = address ?? '0xYOUR_EVM_ADDRESS'
  const mirror = useSubtensorAddress(address).data ?? 'SUBTENSOR_ADDRESS'
  const transfer = `btcli stake transfer -n ${network} -w miner --dest-coldkey ${mirror} \\
  --hotkey ${delegate} --origin-netuid ${relayNetuid} --dest-netuid ${relayNetuid} --amount-alpha AMOUNT`

  return <section className="panel leaderboard" aria-labelledby="relayer-guide-title">
    <div className="panel-heading activity-heading">
      <span className="section-icon"><Route size={19} aria-hidden="true" /></span>
      <div><h2 id="relayer-guide-title">Become a relayer</h2>
        <p>Follow these steps in order. You need the miner CLI, <code>btcli</code> and an EVM wallet for the relayer.</p></div>
    </div>
    <div className="admin-card">
      {address ? <p className="index-note">Relayer wallet: <AddressLink address={address} full /></p>
        : <p className="index-note">Connect your relayer's EVM wallet to fill its address into the commands.</p>}
      <ol className="guide-steps relayer-steps">
        <Step number={1} title="Register a miner hotkey">
          <p>Skip this if your hotkey is already registered on SN{relayNetuid}. Registration costs TAO.</p>
          <Command>{`btcli subnets register -n ${network} -w miner --hotkey default --netuid ${relayNetuid}`}</Command>
        </Step>
        <Step number={2} title="Send gas to your EVM wallet">
          <p>Send TAO from your Subtensor coldkey to the EVM wallet.</p>
          <Command>{`btcli evm fund --evm-key ${evm} --amount-tao 1 -n ${network} -w miner`}</Command>
        </Step>
        <Step number={3} title="Link the wallet to your hotkey">
          <p>If the key is in MetaMask, the CLI prints a link to sign in the browser.</p>
          <Command>{`confluxia link --wallet miner --hotkey default --evm ${evm}`}</Command>
        </Step>
        <Step number={4} title="Move your collateral to the EVM wallet">
          <p>The collateral is SN{relayNetuid} alpha on the delegate hotkey, owned by your EVM wallet’s Subtensor address. What do you have on Subtensor?</p>
          <div className="segmented" role="group" aria-label="What you hold">
            <button type="button" aria-pressed={holding === 'tao'} onClick={() => setHolding('tao')}>I have TAO</button>
            <button type="button" aria-pressed={holding === 'alpha'} onClick={() => setHolding('alpha')}>I have alpha</button>
          </div>
          {holding === 'tao' ? <>
            <p>Buy alpha by staking TAO on the delegate hotkey. The price moves with the pool.</p>
            <Command>{`btcli stake add -n ${network} -w miner --hotkey ${delegate} --netuid ${relayNetuid} --amount-tao AMOUNT`}</Command>
          </> : <>
            <p>If your SN{relayNetuid} alpha is on another hotkey, move it to the delegate hotkey first. Replace CURRENT_HOTKEY.</p>
            <Command>{`btcli stake move -n ${network} -w miner --origin-hotkey CURRENT_HOTKEY --origin-netuid ${relayNetuid} \\
  --dest-hotkey ${delegate} --dest-netuid ${relayNetuid} --amount-alpha AMOUNT`}</Command>
          </>}
          <p>Then hand the alpha to your wallet’s Subtensor address{address ? '' : ' (connect your wallet to fill it in)'}. AMOUNT here is in alpha, not TAO.</p>
          <Command>{transfer}</Command>
          <p>Check the address twice. A transfer to a wrong address cannot be undone.</p>
        </Step>
        <Step number={5} title="Stake as relayer">
          <p>Use the <strong>Stake</strong> panel below. Your relay capacity must cover a withdrawal, so it has to be at least {pools[0].amount} TAO worth.</p>
        </Step>
        <Step number={6} title="Turn relaying on">
          <p>Use the <strong>Link and opt in</strong> panel below.</p>
        </Step>
        <Step number={7} title="Run the relayer">
          <p>In the relayer folder, put this wallet's key in <code>.env</code> as <code>CONFLUXIA_EVM_PRIVATE_KEY</code>. Never enter the key on this page.</p>
          <Command>{'confluxia-relayer --wallet miner --hotkey default'}</Command>
        </Step>
      </ol>
    </div>
  </section>
}
