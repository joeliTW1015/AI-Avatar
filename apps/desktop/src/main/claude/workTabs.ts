import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app } from 'electron'
import type { AppSettings, ClaudeEvent, TabInfo } from '../../shared/types'
import { ClaudeSession } from './session'

/** Each tab runs its own Claude Code process (~300 MB). */
export const MAX_TABS = 6

export interface Tab {
  id: string
  cwd: string
  session: ClaudeSession
  /** Stored session to resume the first time the tab is activated (restored tabs) */
  resume?: string
  /** The CLI has been started (or the transcript opened) at least once */
  started: boolean
  /** The last transcript replay, for a window that subscribed after it was sent */
  history?: Extract<ClaudeEvent, { t: 'history' }>
  /** The last context-window reading, replayed with the history */
  context?: Extract<ClaudeEvent, { t: 'context' }>
}

interface Saved {
  tabs: { id: string; cwd: string; sessionId: string | null }[]
  activeId: string
}

/** Short name of a tab's project, for labels, notifications and the narrator */
export const projectName = (cwd: string): string => basename(cwd) || cwd

/**
 * The project-work sessions, one per tab. One tab is active (the one the UI shows and the
 * project-scoped actions — git, extensions, rewind — apply to); the others keep running in the
 * background. Tabs persist across restarts and are resumed lazily: only the active one starts its
 * CLI at launch, the rest when they are first activated.
 */
export class WorkTabs {
  private tabs = new Map<string, Tab>()
  private activeId = ''
  private file = join(app.getPath('userData'), 'tabs.json')

  constructor(
    private settings: () => AppSettings,
    defaultCwd: string,
    /** Every event of every tab, with the tab it came from */
    private onEvent: (tab: Tab, ev: ClaudeEvent) => void,
    /** The tab list or the active tab changed */
    private onChange: () => void
  ) {
    let saved: Saved | null = null
    try {
      if (existsSync(this.file)) saved = JSON.parse(readFileSync(this.file, 'utf8'))
    } catch (err) {
      console.error('[tabs] unreadable, starting fresh:', err)
    }
    for (const t of saved?.tabs ?? []) this.add(t.cwd, t.sessionId ?? undefined, t.id)
    if (!this.tabs.size) this.add(defaultCwd)
    this.activeId = saved && this.tabs.has(saved.activeId) ? saved.activeId : this.first().id
  }

  private first(): Tab {
    return this.tabs.values().next().value as Tab
  }

  private add(cwd: string, resume?: string, id = randomUUID().slice(0, 8)): Tab {
    const session = new ClaudeSession(this.settings)
    session.cwd = cwd
    const tab: Tab = { id, cwd, session, resume, started: false }
    session.on((ev) => {
      if (ev.t === 'history') tab.history = ev
      else if (ev.t === 'context') tab.context = ev
      if (ev.t === 'init' || ev.t === 'history') {
        tab.cwd = ev.cwd || tab.cwd
        tab.started = true
        this.save()
      }
      this.onEvent(tab, ev)
    })
    this.tabs.set(id, tab)
    return tab
  }

  private save(): void {
    const data: Saved = {
      tabs: [...this.tabs.values()].map((t) => ({
        id: t.id,
        cwd: t.cwd,
        sessionId: t.session.sessionId ?? t.resume ?? null
      })),
      activeId: this.activeId
    }
    try {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(data, null, 2))
      renameSync(tmp, this.file)
    } catch (err) {
      console.error('[tabs] could not save:', err)
    }
  }

  /** Start a tab's CLI (resuming its stored conversation) if it hasn't run yet. */
  async ensure(tab: Tab): Promise<void> {
    if (tab.started) return
    tab.started = true
    if (tab.resume) {
      try {
        await tab.session.open(tab.resume, tab.cwd)
        return
      } catch (err) {
        console.error('[tabs] resume failed, starting fresh:', err)
      }
    }
    await tab.session.start({ cwd: tab.cwd })
  }

  active(): Tab {
    return this.tabs.get(this.activeId) ?? this.first()
  }

  get activeSession(): ClaudeSession {
    return this.active().session
  }

  get(id: string): Tab | undefined {
    return this.tabs.get(id)
  }

  all(): Tab[] {
    return [...this.tabs.values()]
  }

  /** The session holding a pending permission request */
  findPending(reqId: string): ClaudeSession | undefined {
    return this.all().find((t) => t.session.hasPending(reqId))?.session
  }

  list(): { tabs: TabInfo[]; activeId: string } {
    return {
      tabs: this.all().map((t) => ({
        id: t.id,
        cwd: t.cwd,
        name: projectName(t.cwd),
        sessionId: t.session.sessionId ?? t.resume ?? null,
        started: t.started
      })),
      activeId: this.activeId
    }
  }

  /** A tab's transcript replay plus its last context reading, for a window that subscribed late. */
  replay(id: string): Extract<ClaudeEvent, { t: 'history' }> | null {
    const tab = this.tabs.get(id)
    if (!tab?.history) return null
    return tab.context
      ? { ...tab.history, events: [...tab.history.events, tab.context] }
      : tab.history
  }

  async create(cwd = this.active().cwd, resume?: string): Promise<string> {
    if (this.tabs.size >= MAX_TABS) throw new Error(`At most ${MAX_TABS} tabs`)
    const tab = this.add(cwd, resume)
    this.activeId = tab.id
    this.save()
    this.onChange()
    await this.ensure(tab)
    return tab.id
  }

  async activate(id: string): Promise<void> {
    const tab = this.tabs.get(id)
    if (!tab) throw new Error('No such tab')
    this.activeId = id
    this.save()
    this.onChange()
    await this.ensure(tab)
  }

  async close(id: string): Promise<void> {
    const tab = this.tabs.get(id)
    if (!tab) return
    this.tabs.delete(id)
    await tab.session.dispose()
    // Never leave zero tabs: closing the last one opens a fresh one in the same folder.
    if (!this.tabs.size) this.add(tab.cwd)
    if (this.activeId === id) {
      const next = this.first()
      this.activeId = next.id
      void this.ensure(next)
    }
    this.save()
    this.onChange()
  }

  /** Start the active tab (at launch). */
  async init(): Promise<void> {
    await this.ensure(this.active())
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.all().map((t) => t.session.stop()))
  }
}
