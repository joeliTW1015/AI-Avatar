import { useEffect, useState } from 'react'

/** The logo file (services/brand/fetch-cyberlife-logo.sh), served from the characters folder */
const LOGO = 'avatar://assets/_shared/brand/cyberlife-logo.png'

/**
 * The CyberLife wordmark, tinted with the current text colour (it is an alpha mask). Without the
 * file (a fresh checkout) it falls back to the name in the display font.
 */
export function CyberLifeLogo({ className = '' }: { className?: string }): React.JSX.Element {
  const [ok, setOk] = useState<boolean | null>(null)
  useEffect(() => {
    const img = new Image()
    img.onload = () => setOk(true)
    img.onerror = () => setOk(false)
    img.src = LOGO
  }, [])
  if (ok === false) return <span className={`cyberlife-logo-text ${className}`}>CYBERLIFE</span>
  return (
    <span
      className={`cyberlife-logo ${className}`}
      role="img"
      aria-label="CyberLife"
      style={{ maskImage: `url("${LOGO}")`, WebkitMaskImage: `url("${LOGO}")` }}
    />
  )
}
