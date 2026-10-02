import { defaultUrlTransform, type Components } from 'react-markdown'
import { useStore } from '../store/store'
import { errText } from './tabs'

/** Keep file:// links (react-markdown drops them by default) */
export const keepFileLinks = (url: string): string =>
  /^file:/i.test(url) ? url : defaultUrlTransform(url)

/** The file a link points at: no file://, no #L12 / :12 line suffix */
function linkPath(href: string): string {
  let p = href.replace(/^file:\/\//i, '').replace(/#.*$/, '')
  try {
    p = decodeURIComponent(p)
  } catch {
    // keep it as written
  }
  return p.replace(/:\d+(:\d+)?$/, '')
}

function open(href: string): void {
  if (/^(https?|mailto):/i.test(href)) {
    window.open(href, '_blank')
    return
  }
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1].toLowerCase()
  if (href.startsWith('#') || (scheme && scheme !== 'file')) return
  void window.api
    .openPath(linkPath(href))
    .catch((err) =>
      useStore.getState().pushToast({ label: 'FILE', detail: errText(err), tone: 'warn' })
    )
}

/**
 * Links in Claude's replies: web pages open in the browser, files (absolute, or relative to the
 * session's folder) in their default app — never inside the app window.
 */
export const LINKS: Components = {
  a: ({ href, children, title }) => (
    <a
      href={href}
      title={title ?? href}
      onClick={(e) => {
        e.preventDefault()
        if (href && e.detail <= 1) open(href)
      }}
    >
      {children}
    </a>
  )
}
