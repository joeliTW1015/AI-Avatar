import { memo, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import rehypeHighlight from 'rehype-highlight'
import 'highlight.js/styles/github.css'
import { LINKS, keepFileLinks } from './mdLinks'
import { copyText } from './copy'

export function CopyButton({
  text,
  label = 'Copy'
}: {
  text: string
  label?: string
}): React.JSX.Element {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="btn-quiet md-copy"
      data-done={done ? '1' : '0'}
      onClick={() =>
        void copyText(text).then(() => {
          setDone(true)
          setTimeout(() => setDone(false), 1400)
        })
      }
    >
      {done ? 'Copied' : label}
    </button>
  )
}

/** The plain text inside rendered children (a code block's source) */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && 'props' in node)
    return textOf((node.props as { children?: ReactNode }).children)
  return ''
}

const COMPONENTS: Components = {
  ...LINKS,
  // A fenced block: its language and a copy button above, the code scrolling sideways.
  pre: ({ children }) => {
    const code = Array.isArray(children) ? children[0] : children
    const cls =
      (code && typeof code === 'object' && 'props' in code
        ? (code.props as { className?: string }).className
        : '') ?? ''
    const lang = /language-([\w+#.-]+)/.exec(cls)?.[1] ?? ''
    const src = textOf(children).replace(/\n$/, '')
    return (
      <div className="md-code">
        <div className="md-code-head">
          <span className="md-code-lang">{lang || 'text'}</span>
          <CopyButton text={src} />
        </div>
        <pre>{children}</pre>
      </div>
    )
  },
  // Wide tables scroll inside the log instead of pushing it sideways.
  table: ({ children }) => (
    <div className="md-table">
      <table>{children}</table>
    </div>
  )
}

/**
 * Math the way Claude writes it, without eating prices: \( \) and \[ \] become $ / $$, and a
 * dollar sign before an amount ("$5", "$1,200.50") stays a dollar sign. Code is left alone.
 */
function prepareMath(md: string): string {
  return md
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n$$\n${m.trim()}\n$$\n`)
            .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`)
            .replace(/(^|[^\\$])\$(?=\d[\d,]*(?:\.\d+)?(?:[KkMmBb])?(?:[\s,.;:!?)/]|$))/gm, '$1\\$')
    )
    .join('')
}

/**
 * Markdown the way Claude's own apps show it: GitHub-flavoured (tables, task lists), KaTeX math,
 * syntax-highlighted code blocks (highlight.js) with their language and a copy button, links that open outside the app.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex, [rehypeHighlight, { detect: true }]]}
      urlTransform={keepFileLinks}
      components={COMPONENTS}
    >
      {prepareMath(text)}
    </ReactMarkdown>
  )
})
