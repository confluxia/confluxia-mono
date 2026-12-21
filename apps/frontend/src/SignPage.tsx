import { useState } from 'react'
import { FileKey2, Link2Off, Wallet } from 'lucide-react'
import { isAddress, isAddressEqual, type Address } from 'viem'
import { useSignMessage } from 'wagmi'
import { shortHex } from './contracts'
import { AddressLink } from './Links'
import { WorkspaceHeader } from './ProtocolHeader'

/** Only these Confluxia messages can be signed here, so that a crafted link cannot ask for anything else. */
const allowedActions = ['attach_address']

function decode(query: string) {
  const value = new URLSearchParams(query).get('m')
  if (!value) return undefined
  try {
    const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='))
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
  } catch { return undefined }
}

function parse(message: string) {
  const lines = message.split('\n')
  if (lines[0] !== 'Confluxia authentication v1') return undefined
  const field = (name: string) => lines.find((line) => line.startsWith(name + ': '))?.slice(name.length + 2)
  const action = field('Action'), address = field('EVM address'), expires = Number(field('Expires at'))
  if (!action || !allowedActions.includes(action) || !address || !isAddress(address)) return undefined
  return { action, address: address as Address, hotkey: field('Hotkey'), expires }
}

/** Signs a Confluxia link message with the connected wallet, for miners whose EVM key is not in their btcli keystore. */
export function SignPage({ address, connect }: { address?: Address; connect: () => void }) {
  const sign = useSignMessage()
  const [signature, setSignature] = useState('')
  const [copied, setCopied] = useState(false)
  const message = decode(window.location.search)
  const details = message ? parse(message) : undefined
  const expired = details ? details.expires * 1000 <= Date.now() : false
  const wrongWallet = Boolean(details && address && !isAddressEqual(address, details.address))

  async function run() {
    if (!message || !address) return
    setSignature(await sign.signMessageAsync({ account: address, message }).catch(() => ''))
  }

  return <>
    <WorkspaceHeader title="Sign a link message" description="Prove ownership of your EVM address to link it to your miner hotkey." />
    {!details ? (
      <section className="panel record-empty" role="alert">
        <Link2Off size={26} />
        <h2>This link has no valid Confluxia message</h2>
        <p>Run <code>confluxia link --evm 0x…</code> again and open the link it prints.</p>
      </section>
    ) : (
      <section className="panel" aria-labelledby="sign-title">
        <div className="panel-heading activity-heading">
          <span className="section-icon"><FileKey2 size={20} /></span>
          <div><h2 id="sign-title">Review link request</h2>
            <p>Signing costs no gas and sends no transaction.</p>
          </div>
        </div>
        <div className="sign-content">
          <div className="admin-address"><span>Address to prove</span><AddressLink address={details.address} full /></div>
          <div className="admin-address"><span>Hotkey to link</span><code>{details.hotkey}</code></div>
          <div className="sign-message">
            <h3>Message to sign</h3>
            <p>Only sign if you started this request from your own terminal. Check the exact message below.</p>
          </div>
          <pre className="challenge">{message}</pre>
          {expired && <p className="feedback error" role="alert">This message has expired. Run <code>confluxia link</code> again.</p>}
          {!address && <button type="button" className="primary-button" onClick={connect}><Wallet size={17} /> Connect wallet</button>}
          {wrongWallet && <p className="feedback error" role="alert">
            The connected wallet is {shortHex(address!)}. Connect the wallet for {shortHex(details.address)} instead.</p>}
          {address && !wrongWallet && !expired && !signature &&
            <button type="button" className="primary-button" disabled={sign.isPending} onClick={() => void run()}>
              {sign.isPending ? 'Waiting for signature…' : 'Sign message'}</button>}
          {signature && <>
            <label htmlFor="evm-signature">Signature. Paste it into the terminal.</label>
            <pre className="challenge" id="evm-signature">{signature}</pre>
            <button type="button" className="secondary-button" onClick={() => {
              void navigator.clipboard?.writeText(signature).then(() => setCopied(true))
            }}>{copied ? 'Copied' : 'Copy signature'}</button>
          </>}
        </div>
      </section>
    )}
  </>
}
