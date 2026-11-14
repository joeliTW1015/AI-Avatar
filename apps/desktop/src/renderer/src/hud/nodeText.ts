import type { ReactNode } from 'react'

/** The plain text inside rendered children (a code block's source) */
export function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && 'props' in node)
    return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

/** A fenced block's language, from the class of the <code> inside its <pre> */
export function codeLang(children: ReactNode): string {
  const code = Array.isArray(children) ? children[0] : children
  const cls =
    (code && typeof code === 'object' && 'props' in code
      ? (code.props as { className?: string }).className
      : '') ?? ''
  return /language-([\w+#.-]+)/.exec(cls)?.[1] ?? ''
}
