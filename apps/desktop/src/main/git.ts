import { execFile } from 'node:child_process'
import type { GitFile, GitStatus } from '../shared/types'
import { askOnce } from './claude/helper'

const MAX_DIFF = 60_000

function git(cwd: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      args,
      { cwd, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim()))
        // push/pull/fetch report progress on stderr; keep it for the panel's output.
        else resolve(['push', 'pull', 'fetch'].includes(args[0]) ? stdout + stderr : stdout)
      }
    )
    if (input !== undefined) {
      child.stdin?.end(input)
    }
  })
}

export async function status(cwd: string): Promise<GitStatus> {
  const empty: GitStatus = {
    isRepo: false,
    cwd,
    ahead: 0,
    behind: 0,
    files: [],
    branches: [],
    remoteBranches: [],
    remotes: [],
    log: []
  }
  try {
    await git(cwd, ['rev-parse', '--is-inside-work-tree'])
  } catch {
    return empty
  }
  const [porcelain, numstat, numstatStaged, branches, remoteBranches, remotes, log] =
    await Promise.all([
      git(cwd, ['status', '--porcelain=v2', '--branch', '--untracked-files=all']),
      git(cwd, ['diff', '--numstat']).catch(() => ''),
      git(cwd, ['diff', '--numstat', '--staged']).catch(() => ''),
      git(cwd, ['branch', '--format=%(refname:short)']).catch(() => ''),
      git(cwd, ['branch', '-r', '--format=%(refname:short)']).catch(() => ''),
      git(cwd, ['remote']).catch(() => ''),
      git(cwd, ['log', '-15', '--format=%h%x1f%s%x1f%an%x1f%cr']).catch(() => '')
    ])

  const out: GitStatus = { ...empty, isRepo: true }
  const lines = new Map<string, { a: number; r: number }>()
  for (const row of (numstat + numstatStaged).split('\n')) {
    const [a, r, path] = row.split('\t')
    if (!path) continue
    const prev = lines.get(path) ?? { a: 0, r: 0 }
    lines.set(path, { a: prev.a + (Number(a) || 0), r: prev.r + (Number(r) || 0) })
  }
  const files: GitFile[] = []
  for (const row of porcelain.split('\n')) {
    if (row.startsWith('# branch.head ')) out.branch = row.slice(14)
    else if (row.startsWith('# branch.upstream ')) out.upstream = row.slice(18)
    else if (row.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(row)
      if (m) {
        out.ahead = Number(m[1])
        out.behind = Number(m[2])
      }
    } else if (row.startsWith('1 ') || row.startsWith('2 ')) {
      const parts = row.split(' ')
      const xy = parts[1]
      // Renames ("2 ...") carry "path\toldpath" at the end.
      const path = row.startsWith('2 ')
        ? parts.slice(9).join(' ').split('\t')[0]
        : parts.slice(8).join(' ')
      files.push({
        path,
        index: xy[0],
        worktree: xy[1],
        untracked: false,
        ...pick(lines.get(path))
      })
    } else if (row.startsWith('? ')) {
      files.push({ path: row.slice(2), index: '.', worktree: '?', untracked: true })
    }
  }
  out.files = files
  out.branches = branches.split('\n').filter(Boolean)
  out.remoteBranches = remoteBranches.split('\n').filter((b) => b && !b.endsWith('/HEAD'))
  out.remotes = remotes.split('\n').filter(Boolean)
  out.log = log
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, subject, author, date] = l.split('\x1f')
      return { hash, subject, author, date }
    })
  return out
}

function pick(n?: { a: number; r: number }): { added?: number; removed?: number } {
  return n ? { added: n.a, removed: n.r } : {}
}

export const stage = (cwd: string, paths: string[]): Promise<string> =>
  git(cwd, ['add', '--', ...paths])
export const unstage = (cwd: string, paths: string[]): Promise<string> =>
  git(cwd, ['restore', '--staged', '--', ...paths])
export const checkout = (cwd: string, branch: string): Promise<string> =>
  // A name starting with "-" would be read as an option.
  branch.startsWith('-')
    ? Promise.reject(new Error(`Not a branch name: ${branch}`))
    : // Remote branches ("origin/x") get a local tracking branch.
      branch.includes('/')
      ? git(cwd, ['switch', '--track', branch])
      : git(cwd, ['switch', branch])
export const fetch = (cwd: string): Promise<string> => git(cwd, ['fetch', '--all', '--prune'])
export const pull = (cwd: string): Promise<string> => git(cwd, ['pull', '--ff-only'])
export const init = (cwd: string): Promise<string> => git(cwd, ['init'])

const MESSAGE_SYSTEM = `You write git commit messages. Output only the message, no code fences or commentary.
Format: a subject line in the imperative mood, at most 72 characters, optionally with a conventional
prefix (feat, fix, refactor, docs, test, chore) when the repository's recent history uses them; then
a blank line and a short body of bullet points explaining what changed and why, if the change is not
trivial. Match the language of the recent commit subjects.`

/** Stage everything if nothing is staged yet, then ask a small model for a message. */
/** A commit on the remote that this checkout does not have yet */
export interface IncomingCommit {
  title: string
  author: string
  /** Epoch ms */
  time: number
}

/**
 * Commits other people pushed that are not in this checkout yet (fetches first; the working tree
 * is untouched). Empty when there is no upstream, the fetch fails, or all of them are the user's.
 */
export async function incoming(cwd: string, limit = 3): Promise<IncomingCommit[]> {
  const timeout = <T>(p: Promise<T>): Promise<T> =>
    Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000))])
  try {
    await timeout(git(cwd, ['fetch', '--quiet']))
    const me = (await git(cwd, ['config', 'user.email']).catch(() => '')).trim().toLowerCase()
    const out = await git(cwd, [
      'log',
      'HEAD..@{u}',
      '--format=%s%x09%an%x09%ae%x09%ct',
      '-n',
      '30'
    ])
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => l.split('\t'))
      .filter(([, , email]) => email?.toLowerCase() !== me)
      .slice(0, limit)
      .map(([title, author, , ct]) => ({ title, author, time: Number(ct) * 1000 }))
  } catch {
    return []
  }
}

export async function generateMessage(cwd: string, model: string): Promise<string> {
  let staged = await git(cwd, ['diff', '--staged', '--stat'])
  if (!staged.trim()) {
    await git(cwd, ['add', '-A'])
    staged = await git(cwd, ['diff', '--staged', '--stat'])
  }
  if (!staged.trim()) throw new Error('Nothing to commit')
  const diff = (await git(cwd, ['diff', '--staged'])).slice(0, MAX_DIFF)
  const recent = await git(cwd, ['log', '-5', '--format=%s']).catch(() => '')
  const prompt = [
    'Recent commit subjects:',
    recent || '(none — this is the first commit)',
    '',
    'Staged changes (stat):',
    staged,
    '',
    'Staged diff (may be truncated):',
    diff
  ].join('\n')
  const msg = await askOnce(MESSAGE_SYSTEM, prompt, model, 'git')
  if (!msg) throw new Error('The model returned no message')
  return msg.replace(/^```\w*\n?|```$/g, '').trim()
}

export async function commitAndPush(cwd: string, message: string, push: boolean): Promise<string> {
  const out: string[] = []
  out.push(await git(cwd, ['commit', '-F', '-'], message))
  if (push) {
    const branch = (await git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    const upstream = await git(cwd, ['rev-parse', '--abbrev-ref', '@{u}']).catch(() => '')
    if (upstream.trim()) out.push(await git(cwd, ['push']))
    else {
      const remotes = (await git(cwd, ['remote'])).split('\n').filter(Boolean)
      if (!remotes.length) throw new Error('Committed, but this repo has no remote to push to')
      const remote = remotes.includes('origin') ? 'origin' : remotes[0]
      out.push(await git(cwd, ['push', '-u', remote, branch]))
    }
  }
  return out.join('\n').trim()
}
