import { useEffect, useState } from 'react'

/** The logo files (services/brand/build-brand.sh), served from the characters folder */
const LOGOS = {
  /** hexagon with the wordmark across it (square) */
  stack: 'avatar://assets/_shared/brand/cyberlife-logo.png',
  /** hexagon beside the wordmark (wide) */
  wide: 'avatar://assets/_shared/brand/cyberlife-logo-wide.png',
  /** the hexagon alone, for small marks */
  mark: 'avatar://assets/_shared/brand/cyberlife-mark.png'
}

/**
 * The CyberLife logo, tinted with the current text colour (it is an alpha mask). Without the
 * file (a fresh checkout) it falls back to the name in the display font.
 */
export function CyberLifeLogo({
  className = '',
  variant = 'wide'
}: {
  className?: string
  variant?: keyof typeof LOGOS
}): React.JSX.Element {
  const url = LOGOS[variant]
  const [size, setSize] = useState<{ w: number; h: number } | 'missing' | null>(null)
  useEffect(() => {
    const img = new Image()
    img.onload = () => setSize({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => setSize('missing')
    img.src = url
  }, [url])
  if (size === 'missing')
    return <span className={`cyberlife-logo-text ${className}`}>CYBERLIFE</span>
  return (
    <span
      className={`cyberlife-logo ${className}`}
      role="img"
      aria-label="CyberLife"
      style={{
        maskImage: `url("${url}")`,
        WebkitMaskImage: `url("${url}")`,
        ...(size ? { aspectRatio: `${size.w} / ${size.h}` } : {})
      }}
    />
  )
}
