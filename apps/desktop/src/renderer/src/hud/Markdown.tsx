import { memo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import rehypeHighlight from 'rehype-highlight'
import 'highlight.js/styles/github.css'
import { LINKS, keepFileLinks } from './mdLinks'
import { CopyButton } from './CopyButton'
import { codeLang, textOf } from './nodeText'
import { MermaidBlock } from './MermaidBlock'
import { prepareMath } from './mathText'

const COMPONENTS: Components = {
  ...LINKS,
  // A fenced block: its language and a copy button above, the code scrolling sideways.
  pre: ({ children }) => {
    const lang = codeLang(children)
    const src = textOf(children).replace(/\n$/, '')
    if (lang === 'mermaid') return <MermaidBlock src={src} />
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
 * Markdown the way Claude's own apps show it: GitHub-flavoured (tables, task lists), KaTeX math,
 * syntax-highlighted code blocks (highlight.js) with their language and a copy button, Mermaid diagrams, links that open outside the app.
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
