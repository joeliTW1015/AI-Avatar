/** Line icons (16 px grid, currentColor) for the study reader's toolbar buttons. */
const PATHS = {
  folder: 'M2 4.5h4l1.5 1.5H14v6.5H2z',
  search: 'M7 2.8a4.2 4.2 0 1 0 0 8.4 4.2 4.2 0 0 0 0-8.4zM10.2 10.2l3.3 3.3',
  outline: 'M2.5 4h11M5.5 8h8M5.5 12h8',
  bookmark: 'M4.5 2.5h7v11L8 10.7l-3.5 2.8z',
  bookmarkAdd: 'M4.5 2.5h7v11L8 10.7l-3.5 2.8zM8 4.8v3.4M6.3 6.5h3.4',
  notes: 'M3 2.5h10v8l-3 3H3zM10 13.5v-3h3M5.5 6h5M5.5 8.5h3',
  split: 'M2 3h12v10H2zM8 3v10',
  paneBoth: 'M2 3h12v10H2zM9.5 3v10',
  doc: 'M4 2h5.5L12 4.5V14H4zM9.5 2v2.5H12',
  chat: 'M2.5 3h11v7.5H8L5 13v-2.5H2.5z',
  quiz: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM6.2 6.3a1.8 1.8 0 1 1 2.6 1.6c-.5.3-.8.7-.8 1.3M8 11.5v.1',
  export: 'M8 2.5v7M5.2 6.8L8 9.6l2.8-2.8M3 11.5v2h10v-2',
  capture: 'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3',
  speaker: 'M3 6.5h2.5L9 3.5v9L5.5 9.5H3zM11 6a3 3 0 0 1 0 4M12.5 4.5a5.5 5.5 0 0 1 0 7',
  stop: 'M4.5 4.5h7v7h-7z'
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name }: { name: IconName }): React.JSX.Element {
  return (
    <svg
      className="icon"
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}
