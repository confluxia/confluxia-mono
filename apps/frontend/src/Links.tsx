import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { shortHex } from './contracts'

// The links open in a new tab, so that a form or a pending action on this page is not lost.
export function TxLink({ hash, full }: { hash: string; full?: boolean }) {
  return <a className="chain-link" href={'/tx/' + hash} target="_blank" rel="noopener" title={hash}>
    <code>{full ? hash : shortHex(hash)}</code></a>
}

export function AddressLink({ address, full }: { address: string; full?: boolean }) {
  return <a className="chain-link" href={'/address/' + address} target="_blank" rel="noopener" title={address}>
    <code>{full ? address : shortHex(address)}</code></a>
}

export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = window.setTimeout(() => setState('idle'), 1800)
    return () => window.clearTimeout(timer)
  }, [state])

  return (
    <button type="button" className="icon-button copy-button" title={label} aria-label={label} onClick={async () => {
      try {
        await navigator.clipboard.writeText(value)
        setState('copied')
      } catch {
        setState('failed')
      }
    }}>
      {state === 'copied' ? <Check size={15} /> : <Copy size={15} />}
      <span className="sr-only" role="status">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Clipboard unavailable' : ''}</span>
    </button>
  )
}
