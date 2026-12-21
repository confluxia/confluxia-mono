import { ArrowRight, BookOpen, ShieldCheck } from 'lucide-react'

export const orbitLogo = `${import.meta.env.BASE_URL}confluxia.svg`

/** Use the original SVG as a mask so the Orbit mark can catch the blue light. */
function OrbitArtwork() {
  return (
    <svg className="orbit-art" viewBox="0 0 800 320" role="img" aria-label="Confluxia Orbit">
      <defs>
        <mask id="orbit-mark" style={{ maskType: 'alpha' }}>
          <image href={orbitLogo} x="269" y="29" width="262" height="262" />
        </mask>
        <linearGradient id="orbit-light" x2=".55" y2="1">
          <stop stopColor="#fff" />
          <stop offset=".44" stopColor="#b6efff" />
          <stop offset=".75" stopColor="#45ccff" />
          <stop offset="1" stopColor="#22b8fa" />
        </linearGradient>
        <radialGradient id="orbit-halo">
          <stop stopColor="#22b8fa" stopOpacity=".84" />
          <stop offset=".23" stopColor="#22b8fa" stopOpacity=".25" />
          <stop offset="1" stopColor="#0463d7" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="orbit-trails">
          <stop stopColor="#22b8fa" stopOpacity="0" />
          <stop offset=".32" stopColor="#22b8fa" />
          <stop offset=".47" stopColor="#0463d7" stopOpacity=".12" />
          <stop offset=".56" stopColor="#0463d7" stopOpacity=".12" />
          <stop offset=".78" stopColor="#22b8fa" />
          <stop offset="1" stopColor="#22b8fa" stopOpacity=".1" />
        </linearGradient>
        <pattern id="orbit-dots" width="18" height="18" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r=".9" fill="#a4e0ff" opacity=".4" />
        </pattern>
        <g id="orbit-node">
          <circle r="16" fill="url(#orbit-halo)" />
          <circle r="3" fill="#e6f2ff" />
        </g>
      </defs>
      <rect width="800" height="320" fill="url(#orbit-dots)" />
      <g fill="none" stroke="url(#orbit-trails)" strokeWidth=".85">
        {Array.from({ length: 26 }, (_, i) => (
          <path key={i} opacity={i % 5 === 0 ? .9 : .4}
            d={`M0 ${225 + i * 5} C175 ${250 - i * 8} 240 ${170 + i * 2} 400 160 S665 ${180 - i * 9} 800 ${10 + i * 6}`} />
        ))}
      </g>
      <g transform="translate(400 160)">
        <circle r="210" fill="url(#orbit-halo)" />
        <g fill="none" stroke="#8acbff">
          <circle r="139" opacity=".35" />
          <circle r="152" strokeDasharray="1 6" strokeWidth="2" opacity=".5" />
          <circle r="188" opacity=".18" />
          <circle r="242" opacity=".13" />
          <ellipse rx="332" ry="115" transform="rotate(-20)" opacity=".32" />
          <ellipse rx="280" ry="125" transform="rotate(29)" opacity=".22" />
        </g>
        <use href="#orbit-node" x="-139" />
        <use href="#orbit-node" x="112" y="-82" />
        <use href="#orbit-node" x="173" y="74" />
        <use href="#orbit-node" x="-218" y="105" />
        <use href="#orbit-node" x="-172" y="-76" />
      </g>
      <g className="orbit-glyph">
        <rect x="269" y="29" width="262" height="262" mask="url(#orbit-mark)" fill="url(#orbit-light)" />
      </g>
    </svg>
  )
}

export function WorkspaceHeader({ title, description }: { title: string; description: string }) {
  return (
    <header className="workspace-header">
      <OrbitArtwork />
      <h1 className="workspace-title">{title}</h1>
      <p>{description}</p>
    </header>
  )
}

export function PoolHero({ openGuide }: { openGuide: () => void }) {
  return (
    <section className="hero" aria-labelledby="page-title">
      <OrbitArtwork />
      <div className="hero-content">
        <span className="hero-tag"><ShieldCheck size={16} /> Zero-knowledge protocol</span>
        <h1 id="page-title">TAO Privacy Pools</h1>
        <p>Deposit testnet TAO into a shared pool. Use your private note to withdraw to another EVM address.</p>
        <button type="button" className="hero-guide" onClick={openGuide}>
          <BookOpen size={16} /> How it works <ArrowRight size={15} />
        </button>
      </div>
    </section>
  )
}
