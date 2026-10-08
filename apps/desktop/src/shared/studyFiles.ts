import type { StudyFileKind } from './types'

/** Code and plain text: extension → highlight.js language ('' = plain text) */
const CODE: Record<string, string> = {
  txt: '',
  text: '',
  log: '',
  csv: '',
  tsv: '',
  rst: '',
  org: '',
  tex: 'latex',
  sty: 'latex',
  bib: 'latex',
  json: 'json',
  jsonc: 'json',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  cfg: 'ini',
  xml: 'xml',
  html: 'xml',
  htm: 'xml',
  svg: 'xml',
  css: 'css',
  scss: 'scss',
  py: 'python',
  ipy: 'python',
  r: 'r',
  m: 'matlab',
  jl: 'julia',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  c: 'c',
  h: 'c',
  cc: 'cpp',
  cpp: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  java: 'java',
  kt: 'kotlin',
  scala: 'scala',
  go: 'go',
  rs: 'rust',
  swift: 'swift',
  rb: 'ruby',
  php: 'php',
  pl: 'perl',
  lua: 'lua',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'powershell',
  sql: 'sql',
  hs: 'haskell',
  ml: 'ocaml',
  ex: 'elixir',
  erl: 'erlang',
  clj: 'clojure',
  lisp: 'lisp',
  scm: 'scheme',
  v: 'verilog',
  sv: 'verilog',
  vhd: 'vhdl',
  vhdl: 'vhdl',
  asm: 'x86asm',
  s: 'x86asm',
  makefile: 'makefile',
  mk: 'makefile',
  cmake: 'cmake',
  dockerfile: 'dockerfile',
  gradle: 'gradle',
  diff: 'diff',
  patch: 'diff',
  proto: 'protobuf',
  graphql: 'graphql',
  dart: 'dart',
  vue: 'xml'
}
const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif'])
const OFFICE = new Set(['doc', 'docx', 'odt', 'rtf', 'ppt', 'pptx', 'odp', 'xls', 'xlsx', 'ods'])
/** Files named like this without an extension are code too */
const NAMED: Record<string, string> = {
  makefile: 'makefile',
  dockerfile: 'dockerfile',
  readme: '',
  license: '',
  cmakelists: 'cmake'
}

function extOf(name: string): string {
  const base = name.toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1) : ''
}

/** How the study reader shows a file, by its name (null: it can't). */
export function studyKind(name: string): StudyFileKind {
  const ext = extOf(name)
  if (ext === 'pdf') return 'pdf'
  if (ext === 'md' || ext === 'markdown') return 'md'
  // SVG is code (its source) only when asked; as a picture it is more useful.
  if (IMAGE.has(ext) || ext === 'svg') return 'image'
  if (OFFICE.has(ext)) return 'office'
  if (ext in CODE) return 'code'
  if (!ext && name.toLowerCase() in NAMED) return 'code'
  return null
}

/** highlight.js language of a code / text file ('' = plain text) */
export function codeLang(name: string): string {
  const ext = extOf(name)
  return CODE[ext] ?? NAMED[name.toLowerCase()] ?? ''
}

/** Extensions the open-a-file dialog offers */
export const STUDY_EXTENSIONS = [
  'pdf',
  'md',
  'markdown',
  ...IMAGE,
  'svg',
  ...Object.keys(CODE).filter((e) => e !== 'svg')
]

/** Folders the file tree and the watcher leave out */
export const STUDY_SKIP = new Set([
  'node_modules',
  '__pycache__',
  '.git',
  '.venv',
  'venv',
  '.ipynb_checkpoints',
  '.DS_Store'
])

/** Hidden in the tree: dot entries and the folders above */
export const studyHidden = (name: string): boolean => name.startsWith('.') || STUDY_SKIP.has(name)
