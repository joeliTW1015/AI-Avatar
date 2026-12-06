import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app } from 'electron'
import type {
  AppSession,
  AppSettings,
  ChatSource,
  ClaudeEvent,
  WorkEngine,
  EffortLevel,
  NewSessionRequest,
  TabInfo
} from '../../shared/types'
import { asksForTools } from '../chat'
import type { SessionRegistry } from '../sessions/registry'
import { ClaudeSession, type SessionProfile } from './session'
import type { Backend } from '../backend/types'

/** Each page runs its own Claude Code process (~300 MB). */
export const MAX_TABS = 10

export interface Page {
  id: string
  /** The AppSession this page shows */
  appId: string
  /** Claude Code, or a chat API for chat pages whose source is Gemini / the local model */
  session: Backend
  /** The CLI has been started (or the transcript opened) at least once */
  started: boolean
  /** The last transcript replay, for a window that subscribed after it was sent */
  history?: Extract<ClaudeEvent, { t: 'history' }>
  /** The last context-window reading, replayed with the history */
  context?: Extract<ClaudeEvent, { t: 'context' }>
  /** Chat: the light session asked for tools; upgrade when its turn ends */
  escalate?: boolean
  /** Chat: the last message, re-sent after an upgrade */
  lastText?: string
  /** Chat: the music / background line last sent with a message (sent again when it changes) */
  ambience?: string
  /** English Learning Mode as of her last message (to tell her when it changes) */
  learning?: boolean
  /** Chat: the character the conversation was last handed to (see `[Character: …]` in index.ts) */
  speaker?: string
}

interface Saved {
  pages: { id: string; appId: string }[]
  activeId: string
}

/** The pre-sessions tab list (tabs.json), migrated once into work sessions */
interface LegacyTabs {
  tabs: { id: string; cwd: string; sessionId: string | null }[]
  activeId: string
}

/**
 * Who runs a work / study session: its own choice; else Claude when it already has a Claude
 * conversation (so it isn't lost); else the setting. Once Claude is retired, Claude pages move
 * to the default agent (handoff.ts carries their conversation over).
 */
export function engineFor(s: AppSession, settings: AppSettings): WorkEngine {
  const e = s.engine ?? (s.claudeSessionId ? 'claude' : settings.agents.engine)
  if (e !== 'claude' || !settings.claude.retired) return e
  return settings.agents.engine === 'claude' ? 'agy' : settings.agents.engine
}

/** Who answers a chat session: its own choice, else the default (`fallback`: never Claude once retired) */
export function sourceFor(
  s: AppSession,
  settings: AppSettings,
  fallback: () => ChatSource
): ChatSource {
  const src = s.source ?? fallback()
  return src === 'claude' && settings.claude.retired ? fallback() : src
}

/** Short name of a folder, for labels */
export const projectName = (cwd: string): string => basename(cwd) || cwd

/**
 * The open pages, one AppSession each (and a session is on one page at most). One page is
 * active (the one on screen; folder-scoped actions — git, extensions, rewind — apply to it); the
 * others keep running in the background. Pages persist across restarts and resume lazily: only
 * the active one starts its CLI at launch, the rest when first shown.
 */
/** How a page is listed in the Claude app */
const remoteName = (s: AppSession): string => `CyberLife · ${s.name}`

export class Pages {
  private pages = new Map<string, Page>()
  private activeId = ''
  private file = join(app.getPath('userData'), 'pages.json')

  constructor(
    private settings: () => AppSettings,
    readonly registry: SessionRegistry,
    /** How a session of each mode is set up (prompts, tools, permission mode) */
    private profileFor: (s: () => AppSession) => SessionProfile,
    /** Every event of every page, with the page it came from */
    private onEvent: (page: Page, ev: ClaudeEvent) => void,
    /** The page list or the active page changed */
    private onChange: () => void,
    /**
     * The page's session when it isn't Claude Code: a chat API (chat source Gemini / local) or
     * an ACP agent (work / study engine); null = Claude Code
     */
    private makeBackend: (s: () => AppSession, pageId: string) => Backend | null = () => null
  ) {
    let saved: Saved | null = null
    try {
      if (existsSync(this.file)) saved = JSON.parse(readFileSync(this.file, 'utf8'))
      else saved = this.migrateTabs()
    } catch (err) {
      console.error('[pages] unreadable, starting fresh:', err)
    }
    for (const p of saved?.pages ?? []) if (registry.get(p.appId)) this.add(p.appId, p.id)
    // Pages under Remote Control start right away, so the Claude app can reach them.
    for (const page of this.pages.values())
      if (this.sessionOf(page).remote)
        void this.ensure(page).catch((err) => console.error('[pages] remote start failed:', err))
    // No page at all is fine: the user opens or creates one from the New page dialog.
    this.activeId =
      saved && this.pages.has(saved.activeId) ? saved.activeId : (this.first()?.id ?? '')
    this.save()
  }

  /** tabs.json (one work tab per project) → a work session per tab, named after its folder. */
  private migrateTabs(): Saved | null {
    const legacy = join(app.getPath('userData'), 'tabs.json')
    if (!existsSync(legacy)) return null
    const old = JSON.parse(readFileSync(legacy, 'utf8')) as LegacyTabs
    const used = new Map<string, number>()
    const pages = old.tabs.map((t) => {
      const base = projectName(t.cwd)
      const n = (used.get(base) ?? 0) + 1
      used.set(base, n)
      const existing = t.sessionId ? this.registry.byClaudeId(t.sessionId) : undefined
      const s =
        existing ??
        this.registry.create({
          name: n > 1 ? `${base} ${n}` : base,
          mode: 'work',
          cwd: t.cwd,
          claudeSessionId: t.sessionId ?? undefined
        })
      return { id: t.id, appId: s.id }
    })
    renameSync(legacy, `${legacy}.migrated`)
    return { pages, activeId: old.activeId }
  }

  private first(): Page | undefined {
    return this.pages.values().next().value
  }

  /** The AppSession behind a page */
  sessionOf(page: Page): AppSession {
    const s = this.registry.get(page.appId)
    if (!s) throw new Error('This session no longer exists')
    return s
  }

  private add(appId: string, id = randomUUID().slice(0, 8)): Page {
    const page: Page = { id, appId, session: null as unknown as Backend, started: false }
    this.build(page)
    this.pages.set(id, page)
    return page
  }

  /** Create the page's session for its current source and subscribe to it. */
  private build(page: Page): void {
    const appId = page.appId
    const s = (): AppSession => this.sessionOf(page)
    page.session =
      this.makeBackend(s, page.id) ?? new ClaudeSession(this.settings, this.profileFor(s))
    page.session.cwd = s().cwd
    if (s().remote) page.session.wantRemote(remoteName(s()))
    if (s().ultracode) page.session.wantUltracode(true)
    page.session.on((ev) => {
      if (ev.t === 'history') page.history = ev
      else if (ev.t === 'context') page.context = ev
      if (ev.t === 'init' || ev.t === 'history') {
        page.started = true
        // API chats keep their own transcript; the Claude id stays for switching back.
        const kind = page.session.kind
        const engine = this.engineOf(s())
        this.registry.update(appId, {
          ...(kind === 'claude' ? { claudeSessionId: ev.sessionId } : {}),
          ...(kind === 'acp' && engine !== 'claude' && ev.sessionId
            ? { acpSessions: { ...s().acpSessions, [engine]: ev.sessionId } }
            : {}),
          lastUsedAt: Date.now()
        })
        this.onChange()
      }
      // Ultracode could not be applied (model, workflows off): the page no longer keeps it.
      if (ev.t === 'ultracode' && !ev.on && s().ultracode) {
        this.registry.update(appId, { ultracode: false })
        this.onChange()
      }
      if (s().mode === 'chat' && page.session.kind === 'claude') this.chatUpgrade(page, ev)
      this.onEvent(page, ev)
    })
  }

  /**
   * Who answers a chat page (Claude / Gemini / local; '' = the default). The page gets a new
   * session for the new source, which replays its own transcript.
   */
  async setSource(id: string | undefined, source: ChatSource | ''): Promise<void> {
    const page = this.pick(id)
    const s = this.sessionOf(page)
    if (s.mode !== 'chat') throw new Error('Only chat pages can change where replies come from')
    if (page.session.working) throw new Error('She is still answering; try again in a moment')
    // A model id belongs to one source: back to that source's default.
    this.registry.update(s.id, { source: source || undefined, model: '' })
    await page.session.dispose()
    this.build(page)
    page.started = false
    page.history = undefined
    page.context = undefined
    this.onChange()
    await this.ensure(page)
  }

  /**
   * Chat starts as a light session (its own prompt, web tools only). When it answers
   * NEEDS_TOOLS, resume the same conversation as a full Claude Code session and ask again.
   */
  private chatUpgrade(page: Page, ev: ClaudeEvent): void {
    const s = this.sessionOf(page)
    if (ev.t === 'user') page.lastText = ev.text
    if (ev.t === 'text' && !s.full && asksForTools(ev.text)) page.escalate = true
    if (ev.t !== 'result' || !page.escalate) return
    page.escalate = false
    this.registry.update(s.id, { full: true })
    const resume = page.session.sessionId ?? undefined
    void page.session
      .start({ cwd: s.cwd, resume })
      .then(() =>
        page.session.send(`(Your tools are available now.) ${page.lastText ?? ''}`, [], false)
      )
      .catch((err) => console.error('[chat] upgrade failed:', err))
  }

  private save(): void {
    const data: Saved = {
      pages: [...this.pages.values()].map((p) => ({ id: p.id, appId: p.appId })),
      activeId: this.activeId
    }
    try {
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(data, null, 2))
      renameSync(tmp, this.file)
    } catch (err) {
      console.error('[pages] could not save:', err)
    }
  }

  /**
   * Stop a page's CLI so something else (a terminal) can carry on its conversation; the next
   * message here resumes it again, transcript and all.
   */
  async release(page: Page): Promise<void> {
    await page.session.stop()
    page.started = false
  }

  /** Switch Remote Control for a page (Claude: per-session bridge; Antigravity: machine-wide daemon). */
  async setRemote(page: Page, on: boolean): Promise<void> {
    const s = this.sessionOf(page)
    if (s.mode !== 'work') throw new Error('Remote Control is for work pages')
    const agy = this.engineOf(s) === 'agy'
    if (!agy) this.registry.update(s.id, { remote: on })
    if (on) {
      if (!agy) page.session.wantRemote(remoteName(s))
      if (!page.started || !page.session.running) {
        page.started = false
        await this.ensure(page)
      }
      await page.session.setRemote(true, remoteName(s))
    } else await page.session.setRemote(false)
    if (agy) this.syncAgyRemote(on)
    this.onChange()
  }

  /** Antigravity's Remote Control daemon is machine-wide: keep every agy work page's toggle in sync. */
  syncAgyRemote(on: boolean): void {
    let changed = false
    for (const p of this.pages.values()) {
      const s = this.sessionOf(p)
      if (s.mode === 'work' && this.engineOf(s) === 'agy' && !!s.remote !== on) {
        this.registry.update(s.id, { remote: on })
        changed = true
      }
    }
    if (changed) this.onChange()
  }

  /** Start a page's CLI (resuming its conversation) if it hasn't run yet. */
  async ensure(page: Page): Promise<void> {
    if (page.started) return
    page.started = true
    const s = this.sessionOf(page)
    if (page.session.kind === 'api') {
      await page.session.start({ cwd: s.cwd })
      return
    }
    if (page.session.kind === 'acp') {
      const engine = this.engineOf(s)
      const resume = engine === 'claude' ? undefined : s.acpSessions?.[engine]
      await page.session.start({ cwd: s.cwd, resume })
      return
    }
    if (s.claudeSessionId) {
      try {
        await page.session.open(s.claudeSessionId, s.cwd)
        return
      } catch (err) {
        console.error('[pages] resume failed, starting fresh:', err)
      }
    }
    await page.session.start({ cwd: s.cwd })
  }

  /** The page on screen (none when every page is closed) */
  active(): Page | null {
    return this.pages.get(this.activeId) ?? this.first() ?? null
  }

  /** The active page's session; throws when no page is open. */
  get activeSession(): Backend {
    return this.pick().session
  }

  get(id: string): Page | undefined {
    return this.pages.get(id)
  }

  /** A page by id, or the active one; throws when there is none. */
  pick(id?: string): Page {
    const page = (id && this.pages.get(id)) || this.active()
    if (!page) throw new Error('No page is open: open or create a session first (Ctrl+T)')
    return page
  }

  all(): Page[] {
    return [...this.pages.values()]
  }

  /** The session holding a pending permission request */
  findPending(reqId: string): Backend | undefined {
    return this.all().find((p) => p.session.hasPending(reqId))?.session
  }

  list(): { tabs: TabInfo[]; activeId: string } {
    return {
      tabs: this.all().map((p) => {
        const s = this.sessionOf(p)
        return {
          id: p.id,
          appSessionId: s.id,
          mode: s.mode,
          name: s.name,
          cwd: s.cwd,
          ...(s.doc ? { doc: s.doc } : {}),
          ...(s.folder ? { folder: s.folder } : {}),
          sessionId: p.session.sessionId ?? s.claudeSessionId,
          model: s.model ?? '',
          effort: s.effort ?? '',
          started: p.started,
          working: p.session.working,
          ...(s.remote ? { remote: true } : {}),
          ...(s.ultracode ? { ultracode: true } : {}),
          ...(s.mode === 'chat' ? { source: this.sourceOf(s) } : { engine: this.engineOf(s) }),
          backend: p.session.kind
        }
      }),
      activeId: this.activeId
    }
  }

  /** A page's transcript replay plus its last context reading, for a window that subscribed late. */
  replay(id: string): Extract<ClaudeEvent, { t: 'history' }> | null {
    const page = this.pages.get(id)
    if (!page?.history) return null
    return page.context
      ? { ...page.history, events: [...page.history.events, page.context] }
      : page.history
  }

  /** Create a session and show it on a new page. */
  async create(req: NewSessionRequest): Promise<string> {
    if (req.claudeSessionId) {
      const taken = this.registry.byClaudeId(req.claudeSessionId)
      if (taken) return this.open(taken.id)
    }
    if (this.pages.size >= MAX_TABS) throw new Error(`At most ${MAX_TABS} pages`)
    const s = this.registry.create(req)
    return this.open(s.id)
  }

  /** Show a session: switch to its page, or open one. */
  async open(appId: string): Promise<string> {
    if (!this.registry.get(appId)) throw new Error('No such session')
    const existing = this.all().find((p) => p.appId === appId)
    if (existing) {
      await this.activate(existing.id)
      return existing.id
    }
    if (this.pages.size >= MAX_TABS) throw new Error(`At most ${MAX_TABS} pages`)
    const page = this.add(appId)
    this.registry.update(appId, { lastUsedAt: Date.now() })
    this.activeId = page.id
    this.save()
    this.onChange()
    await this.ensure(page)
    return page.id
  }

  async activate(id: string): Promise<void> {
    const page = this.pages.get(id)
    if (!page) throw new Error('No such page')
    this.activeId = id
    this.registry.update(page.appId, { lastUsedAt: Date.now() })
    this.save()
    this.onChange()
    await this.ensure(page)
  }

  /** Put the pages in this order (ids it doesn't name keep their place after the named ones). */
  reorder(ids: string[]): void {
    const next = new Map<string, Page>()
    for (const id of ids) {
      const page = this.pages.get(id)
      if (page) next.set(id, page)
    }
    for (const [id, page] of this.pages) if (!next.has(id)) next.set(id, page)
    if ([...next.keys()].join() === [...this.pages.keys()].join()) return
    this.pages = next
    this.save()
    this.onChange()
  }

  async close(id: string): Promise<void> {
    const page = this.pages.get(id)
    if (!page) return
    this.pages.delete(id)
    await page.session.dispose()
    if (this.activeId === id) {
      const next = this.first()
      this.activeId = next?.id ?? ''
      if (next) void this.ensure(next)
    }
    this.save()
    this.onChange()
  }

  rename(appId: string, name: string): void {
    if (!name.trim()) throw new Error('A session needs a name')
    this.registry.update(appId, { name: name.trim() })
    this.onChange()
  }

  /** Close the session's page (if open), then delete it. */
  async remove(appId: string): Promise<void> {
    const page = this.all().find((p) => p.appId === appId)
    if (page) await this.close(page.id)
    await this.registry.delete(appId)
    this.onChange()
  }

  /** Model and effort of a page's session (remembered in the registry). */
  async setModel(id: string | undefined, model: string): Promise<void> {
    const page = this.pick(id)
    this.registry.update(page.appId, { model })
    // The app defaults (settings.claude / chat / study) name Claude models; other agents keep theirs.
    const claude = page.session.kind === 'claude'
    if (page.session.running)
      await page.session.setModel(model || (claude ? this.defaultModel(page) : ''))
    if (!claude) this.clampEffort(page)
    this.onChange()
  }

  /** The page's effort when the new model doesn't offer it: the nearest lower level it has. */
  private clampEffort(page: Page): void {
    const s = this.sessionOf(page)
    const effort = s.effort
    const models = page.session.getCapabilities()?.models ?? []
    const m =
      (s.model ? models.find((x) => x.value === s.model) : undefined) ??
      models.find((x) => x.current)
    if (!effort || !m?.efforts.length || m.efforts.includes(effort)) return
    const order: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max']
    const lower = order
      .slice(0, order.indexOf(effort))
      .reverse()
      .find((e) => m.efforts.includes(e))
    this.registry.update(page.appId, { effort: lower ?? m.efforts[0] })
  }

  async setEffort(id: string | undefined, effort: EffortLevel | ''): Promise<void> {
    const page = this.pick(id)
    this.registry.update(page.appId, { effort })
    const claude = page.session.kind === 'claude'
    if (page.session.running)
      await page.session.setEffort(effort || (claude ? this.defaultEffort(page) : ''))
    this.onChange()
  }

  /** Ultracode for a work page; remembered per session and applied whenever its CLI starts. */
  async setUltracode(id: string | undefined, on: boolean): Promise<void> {
    const page = this.pick(id)
    const s = this.sessionOf(page)
    if (s.mode !== 'work') throw new Error('Ultracode is for work pages')
    this.registry.update(s.id, { ultracode: on })
    try {
      if (page.session.running) await page.session.setUltracode(on)
      else page.session.wantUltracode(on)
    } catch (err) {
      this.registry.update(s.id, { ultracode: false })
      throw err
    } finally {
      this.onChange()
    }
  }

  /** Who answers a chat session: its own choice, else the setting (auto = Gemini with a key) */
  sourceOf(s: AppSession): ChatSource {
    return sourceFor(s, this.settings(), this.chatSource)
  }

  /** Who runs a work / study session (see engineFor) */
  engineOf(s: AppSession): WorkEngine {
    return engineFor(s, this.settings())
  }

  /**
   * After "no more Claude" was switched: pages whose backend no longer matches (a Claude page
   * that should now run on Antigravity, or back) get a new one; busy pages are left alone.
   */
  async reroute(): Promise<void> {
    const startActive: Page[] = []
    for (const page of this.pages.values()) {
      const s = this.sessionOf(page)
      const want = s.mode === 'chat' ? this.sourceOf(s) === 'claude' : this.engineOf(s) === 'claude'
      if (want === (page.session.kind === 'claude') || page.session.working) continue
      const wasStarted = page.started
      await page.session.dispose()
      this.build(page)
      page.started = false
      page.history = undefined
      page.context = undefined
      if (wasStarted && page.id === this.activeId) startActive.push(page)
    }
    this.onChange()
    for (const page of startActive) await this.ensure(page).catch(() => undefined)
    if (startActive.length) this.onChange()
  }

  /** Switch a work / study page to another agent; each agent keeps its own conversation. */
  async setEngine(id: string | undefined, engine: WorkEngine | ''): Promise<void> {
    const page = this.pick(id)
    const s = this.sessionOf(page)
    if (s.mode === 'chat') throw new Error('Chat pages pick a source, not an engine')
    if (page.session.working)
      throw new Error('This page is still working; wait for the turn to end')
    this.registry.update(s.id, {
      engine: engine || this.settings().agents.engine,
      model: '',
      effort: ''
    })
    await page.session.dispose()
    this.build(page)
    page.started = false
    page.history = undefined
    page.context = undefined
    this.onChange()
    await this.ensure(page)
  }

  /**
   * Clear a page's conversation in-place: keep the page, folder and model settings, drop stored
   * conversation IDs / local transcripts, reset the log, and start a fresh backend session.
   */
  async clear(id?: string, beforeRestart?: (s: AppSession, pageId: string) => void): Promise<void> {
    const page = this.pick(id)
    const s = this.sessionOf(page)
    if (page.session.working)
      throw new Error('This page is still working; wait for the turn to end')
    beforeRestart?.(s, page.id)
    rmSync(join(app.getPath('userData'), 'chats', `${s.id}.jsonl`), { force: true })
    this.registry.update(s.id, {
      claudeSessionId: null,
      acpSessions: undefined,
      full: undefined,
      ...(s.mode === 'work' ? { chapter: '' } : {}),
      lastUsedAt: Date.now()
    })
    await page.session.dispose()
    this.build(page)
    page.started = false
    page.history = { t: 'history', sessionId: '', cwd: s.cwd, events: [] }
    page.context = undefined
    page.escalate = false
    page.lastText = undefined
    page.ambience = undefined
    page.learning = undefined
    page.speaker = undefined
    this.onEvent(page, page.history)
    this.onChange()
    await this.ensure(page)
  }

  /** Set by main: settings.chat.source resolved (auto → gemini when a key exists) */
  chatSource: () => ChatSource = () => 'claude'

  /** Chat's and study's own default (empty: the Claude Code one) */
  private modeDefault(page: Page, key: 'model' | 'effort'): string {
    const s = this.settings()
    const mode = this.sessionOf(page).mode
    return mode === 'chat' ? s.chat[key] : mode === 'study' ? s.study[key] : ''
  }

  /** The model a session uses when it has none of its own */
  defaultModel(page: Page): string {
    const s = this.settings()
    return this.modeDefault(page, 'model') || s.claude.model
  }

  defaultEffort(page: Page): EffortLevel | '' {
    const s = this.settings()
    return (this.modeDefault(page, 'effort') as EffortLevel | '') || s.claude.effort
  }

  /** Start the active page (at launch). */
  async init(): Promise<void> {
    const page = this.active()
    if (page) await this.ensure(page)
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.all().map((p) => p.session.stop()))
  }
}
