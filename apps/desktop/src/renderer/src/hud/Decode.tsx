import { useDecode } from './useDecode'

/** Text that decodes in, DBH style (panel and card titles) */
export function Decode({ text, ms }: { text: string; ms?: number }): React.JSX.Element {
  return <>{useDecode(text, ms)}</>
}
