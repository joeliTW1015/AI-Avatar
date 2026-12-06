import { useEffect, useRef, useState } from 'react'
import type {
  AppSettings,
  CharacterBundle,
  Lang,
  LlmKeyStatus,
  LlmTestResult,
  MusicLibrary,
  PermissionMode,
  SettingsPatch,
  SpokenLine,
  VoiceCandidate,
  WorkEngine
} from '../../../shared/types'
import { activePage, useStore } from '../store/store'
import { availableAlarmSounds, play, playBoot, previewAlarm } from './sfx'
import {
  DEFAULT_BINDINGS,
  NINTENDO_BINDINGS,
  PAD_ACTIONS,
  buttonName,
  type PadAction
} from '../../../shared/gamepad'
import { PadGlyph } from '../gamepad/PadGlyph'
import { PadDiagram } from '../gamepad/PadDiagram'
import { usePadFrame } from '../gamepad/usePadFrame'
import { captureNext, rumble } from '../gamepad/controller'
import { ALARM_SOUNDS } from '../../../shared/alarms'
import { ServicesControl } from './ServicesControl'
import { MemorySection } from './MemorySection'
import { BondSection } from './BondSection'
import { CyberLifeLogo } from './CyberLifeLogo'
import { APP_NAME } from '../../../shared/app'
import { errText } from './tabs'
import { formatDuration } from '../../../shared/format'
import {
  SCENES,
  splatSlug,
  type BuiltinSceneId,
  type SceneId,
  type SplatScene
} from '../../../shared/scenes'
import { SCENE_LOOKS, canAdjustScene, sceneUrl } from '../stage/scenes'
import { Decode } from './Decode'
import {
  ALL_PAGES,
  GROUPS,
  isSettingsPage,
  type GroupDef,
  type PageDef,
  type SettingsPage as Page
} from '../../../shared/settingsPages'

const LANGS: { value: Lang; label: string }[] = [
  { value: 'en', label: '英文' },
  { value: 'zh', label: '中文' }
]

/** Used when the CLI hasn't reported its models yet (no page has started): the family aliases,
    which Claude Code always points at the newest model of each (no ids to go stale here) */
const MODELS = ['fable', 'opus', 'sonnet', 'haiku']

const PLACEHOLDERS: [string, string][] = [
  ['{{name}}', '角色名字'],
  ['{{persona}}', '角色個性（persona.md）'],
  ['{{memory}}', '角色記得的使用者資訊與最近經過（所有角色共用的記憶）'],
  ['{{speechLang}}', '說話語言'],
  ['{{maxSpeech}}', '語音長度上限'],
  ['{{subtitleRule}}', '字幕翻譯規則（不需要字幕時自動改寫）'],
  ['{{format}}', '輸出 JSON 格式（依字幕設定自動產生）']
]

const LINE_KEYS: [string, string][] = [
  ['ack', '收到指令'],
  ['permission', '請求權限'],
  ['plan', '提出計畫'],
  ['welcome', '開啟時歡迎（模型失敗時）'],
  ['idle', '閒置時（模型失敗時）'],
  ['interrupt', '被中斷'],
  ['tool:Read', '讀檔'],
  ['tool:Edit', '修改檔案'],
  ['tool:Write', '建立檔案'],
  ['tool:Bash', '執行指令'],
  ['tool:Grep', '搜尋內容'],
  ['tool:Glob', '搜尋檔案'],
  ['tool:WebSearch', '網路搜尋'],
  ['tool:WebFetch', '讀取網頁'],
  ['tool:Agent', '派出子代理']
]

/* ---------- small form primitives ---------- */

function Field(props: {
  label: string
  hint?: string
  children: React.ReactNode
  wide?: boolean
}): React.JSX.Element {
  return (
    <label className={`field${props.wide ? ' field-wide' : ''}`}>
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span className="field-hint">{props.hint}</span>}
    </label>
  )
}

function Toggle(props: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}): React.JSX.Element {
  return (
    <label className="toggle" data-disabled={props.disabled ? '1' : '0'}>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span className="toggle-track" aria-hidden="true" />
      <span>{props.label}</span>
    </label>
  )
}

/** Pet window sizes (fixed, see Pet mode) */
const PET_SIZES = [
  { value: 's', label: '小', width: 260, height: 380 },
  { value: 'm', label: '中', width: 320, height: 460 },
  { value: 'l', label: '大', width: 400, height: 580 }
] as const

/**
 * A dropdown of Claude Code models (uses the live list only when the active page is on Claude,
 * otherwise the family aliases), keeping any saved custom value.
 */
function ModelSelect(props: {
  value: string
  /** Label for "no choice" (leave out when a model is required) */
  empty?: string
  onChange: (v: string) => void
}): React.JSX.Element {
  const isClaude = useStore((s) => activePage(s)?.backend === 'claude')
  const live = useStore((s) => s.models)
  const options =
    isClaude && live.length
      ? live
          .filter((m) => m.value !== 'default')
          .map((m) => ({ value: m.value, label: m.displayName }))
      : MODELS.map((m) => ({ value: m, label: m }))
  const known = options.some((o) => o.value === props.value)
  return (
    <select value={props.value} onChange={(e) => props.onChange(e.target.value)}>
      {props.empty !== undefined && <option value="">{props.empty}</option>}
      {props.value && !known && <option value={props.value}>{props.value}（自訂）</option>}
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

function Segmented<T extends string>(props: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  label: string
}): React.JSX.Element {
  return (
    <div className="modes" role="group" aria-label={props.label}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={props.value === o.value}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/* ---------- pages ---------- */

const PAGE_KEY = 'settings-page'

/** Title and one-line description at the top of a page */
function PageHead({ page }: { page: Page }): React.JSX.Element {
  const p = ALL_PAGES.find((x) => x.id === page)!
  return (
    <div className="settings-page-head">
      <span className="label">{p.group.label}</span>
      <h2 className="settings-page-title">{p.label}</h2>
      <p className="field-hint">{p.hint}</p>
    </div>
  )
}

/* ---------- panel ---------- */

export function SettingsPanel(): React.JSX.Element | null {
  const open = useStore((s) => s.settingsOpen)
  const settings = useStore((s) => s.settings)
  // A page asked for from outside (Chloe, a voice command) restarts the dialog on that page.
  const asked = useStore((s) => s.settingsPage)
  if (!open || !settings) return null
  return <SettingsDialog key={asked?.seq ?? 0} initial={settings} asked={asked?.id} />
}

function SettingsDialog({
  initial,
  asked
}: {
  initial: AppSettings
  asked?: Page
}): React.JSX.Element {
  const [page, setPageRaw] = useState<Page>(() => {
    if (asked) return asked
    const saved = localStorage.getItem(PAGE_KEY)
    return isSettingsPage(saved) ? saved : 'profile'
  })
  const [query, setQuery] = useState('')
  const setPage = (p: Page): void => {
    setPageRaw(p)
    localStorage.setItem(PAGE_KEY, p)
  }
  // Local draft keeps typing responsive; changes are saved (debounced) as patches.
  const [draft, setDraft] = useState<AppSettings>(initial)
  const pending = useRef<SettingsPatch>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const close = (): void => useStore.getState().setSettingsOpen(false)
  // The character being edited lives here, so unsaved edits survive moving between its pages.
  const ce = useCharacterEditor(draft.character)

  const flush = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    const patch = pending.current
    pending.current = {}
    if (Object.keys(patch).length) void window.api.updateSettings(patch)
  }

  function set<K extends keyof AppSettings>(
    section: K,
    value: Partial<AppSettings[K]> | AppSettings[K]
  ): void {
    setDraft((d) => ({
      ...d,
      [section]: typeof value === 'object' ? { ...(d[section] as object), ...value } : value
    }))
    const prev = pending.current[section]
    pending.current = {
      ...pending.current,
      [section]: typeof value === 'object' ? { ...(prev as object), ...value } : value
    }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(flush, 400)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      flush()
    }
  }, [])

  const q = query.trim().toLowerCase()
  const hits = q
    ? ALL_PAGES.filter((p) =>
        `${p.label} ${p.hint} ${p.keys} ${p.group.label} ${p.group.zh}`.toLowerCase().includes(q)
      )
    : []
  const current = ALL_PAGES.find((p) => p.id === page)!
  const tabProps = { settings: draft, set }

  const entry = (p: PageDef, group?: GroupDef): React.JSX.Element => (
    <button
      key={p.id}
      aria-current={page === p.id}
      onClick={() => {
        setPage(p.id)
        setQuery('')
      }}
    >
      <span className="settings-nav-label">{p.label}</span>
      <span className="settings-nav-hint">
        {group ? `${group.zh} · ` : ''}
        {p.hint}
      </span>
    </button>
  )

  return (
    <div className="settings-backdrop" role="dialog" aria-modal="true" aria-label="設定">
      <div className="settings">
        <header className="settings-head">
          <div className="settings-brand">
            <CyberLifeLogo className="settings-logo" />
            <div>
              <div className="label settings-eyebrow">
                <Decode text="System configuration" />
              </div>
              <h1 className="settings-title">設定</h1>
            </div>
          </div>
          <button className="settings-close" onClick={close} aria-label="關閉設定">
            <span className="label">Close · Esc</span>
          </button>
        </header>
        <nav className="settings-nav" aria-label="設定分類">
          <input
            className="settings-search"
            type="search"
            value={query}
            placeholder="搜尋設定…"
            aria-label="搜尋設定"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && hits[0]) {
                setPage(hits[0].id)
                setQuery('')
              }
            }}
          />
          {q ? (
            <div className="settings-nav-list">
              {hits.length ? (
                hits.map((p) => entry(p, p.group))
              ) : (
                <p className="field-hint settings-nav-empty">沒有符合的設定頁。</p>
              )}
            </div>
          ) : (
            <div className="settings-nav-list">
              {GROUPS.map((g) => {
                const active = g.id === current.group.id
                return (
                  <div className="settings-group" key={g.id} data-open={active ? '1' : undefined}>
                    <button
                      className="settings-group-head"
                      aria-expanded={active}
                      onClick={() => !active && setPage(g.pages[0].id)}
                    >
                      <span className="label">{g.label}</span>
                      <span className="settings-group-zh">{g.zh}</span>
                      <span className="settings-group-count">{g.pages.length}</span>
                    </button>
                    {active && g.pages.map((p) => entry(p))}
                  </div>
                )
              })}
            </div>
          )}
          <div className="settings-about">
            <CyberLifeLogo className="settings-about-logo" />
            <span className="label">{APP_NAME}</span>
            <span className="settings-about-note">Thank you for choosing CyberLife.</span>
          </div>
        </nav>
        <div className="settings-body">
          <div className="settings-section" key={page}>
            <PageHead page={page} />
            {page === 'profile' && <ProfilePage ce={ce} set={set} settings={draft} />}
            {page === 'memory' && <MemoryPage {...tabProps} />}
            {page === 'voiceref' && <VoiceRefPage ce={ce} set={set} settings={draft} />}
            {page === 'lines' && <LinesPage ce={ce} set={set} settings={draft} />}
            {page === 'speaking' && <SpeakingPage {...tabProps} />}
            {page === 'dictation' && <DictationPage {...tabProps} />}
            {page === 'talk' && <TalkPage {...tabProps} />}
            {page === 'services' && <ServicesPage {...tabProps} />}
            {page === 'volume' && <VolumePage {...tabProps} />}
            {page === 'alarm' && <AlarmPage {...tabProps} />}
            {page === 'appearance' && <AppearancePage {...tabProps} />}
            {page === 'background' && <BackgroundPage {...tabProps} />}
            {page === 'library' && <LibraryPage {...tabProps} />}
            {page === 'avatar' && <AvatarPage {...tabProps} />}
            {page === 'cyberlife' && <CyberLifePage {...tabProps} />}
            {page === 'pet' && <PetPage {...tabProps} />}
            {page === 'gamepad' && <GamepadPage {...tabProps} />}
            {page === 'claude' && <ClaudePage {...tabProps} />}
            {page === 'chatstudy' && <ChatStudyPage {...tabProps} />}
            {page === 'narrator' && <NarratorPage {...tabProps} />}
            {page === 'prompt' && <PromptPage {...tabProps} />}
            {page === 'notify' && <NotifyPage {...tabProps} />}
            {page === 'budget' && <BudgetPage {...tabProps} />}
          </div>
        </div>
      </div>
    </div>
  )
}

interface TabProps {
  settings: AppSettings
  set: <K extends keyof AppSettings>(
    section: K,
    value: Partial<AppSettings[K]> | AppSettings[K]
  ) => void
}

/* ---------- character ---------- */

/** The character being edited (several pages share it, and its unsaved edits) */
interface CharacterEditor {
  list: { id: string; name: string }[]
  id: string
  setId: (id: string) => void
  bundle: CharacterBundle | null
  candidates: VoiceCandidate[]
  dirty: boolean
  status: string
  reload: (target: string) => void
  edit: (patch: Partial<CharacterBundle>) => void
  editVoice: (patch: Partial<CharacterBundle['config']['voice']>) => void
  editLines: (key: string, lines: SpokenLine[]) => void
  save: () => Promise<void>
}

function useCharacterEditor(active: string): CharacterEditor {
  const [list, setList] = useState<{ id: string; name: string }[]>([])
  const [id, setId] = useState(active)
  const [bundle, setBundle] = useState<CharacterBundle | null>(null)
  const [candidates, setCandidates] = useState<VoiceCandidate[]>([])
  const [dirty, setDirty] = useState(false)
  const [status, setStatus] = useState('')

  useEffect(() => {
    void window.api.listCharacters().then(setList)
  }, [])

  const reload = (target: string): void => {
    void window.api.getCharacterBundle(target).then((b) => {
      setBundle(b)
      setDirty(false)
    })
    void window.api.listVoiceCandidates(target).then(setCandidates)
  }
  useEffect(() => reload(id), [id])

  const edit = (patch: Partial<CharacterBundle>): void => {
    if (!bundle) return
    setBundle({ ...bundle, ...patch })
    setDirty(true)
  }
  const editVoice = (patch: Partial<CharacterBundle['config']['voice']>): void => {
    if (bundle) edit({ config: { ...bundle.config, voice: { ...bundle.config.voice, ...patch } } })
  }
  const editLines = (key: string, lines: SpokenLine[]): void => {
    if (bundle)
      edit({ config: { ...bundle.config, lines: { ...bundle.config.lines, [key]: lines } } })
  }
  const save = async (): Promise<void> => {
    if (!bundle) return
    await window.api.saveCharacter(id, { config: bundle.config, persona: bundle.persona })
    setDirty(false)
    setStatus('已儲存')
  }
  return {
    list,
    id,
    setId,
    bundle,
    candidates,
    dirty,
    status,
    reload,
    edit,
    editVoice,
    editLines,
    save
  }
}

interface CharacterProps extends TabProps {
  ce: CharacterEditor
}

/** Which character is being edited, switching to it, and saving (on every page that edits it) */
function CharacterBar({ ce, settings, set }: CharacterProps): React.JSX.Element {
  const { list, id, setId, dirty, status, save } = ce
  const active = settings.character === id
  return (
    <div className="settings-row">
      <Field label="角色">
        <select value={id} onChange={(e) => setId(e.target.value)}>
          {list.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}（{x.id}）
            </option>
          ))}
        </select>
      </Field>
      <div className="settings-actions">
        {active ? (
          <span className="badge">目前使用中</span>
        ) : (
          <button className="btn" onClick={() => set('character', id)}>
            切換成這個角色
          </button>
        )}
        <button className="btn btn-primary" disabled={!dirty} onClick={save}>
          儲存角色
        </button>
        {status && !dirty && <span className="field-hint">{status}</span>}
      </div>
    </div>
  )
}

function ProfilePage(props: CharacterProps): React.JSX.Element {
  const { bundle, edit } = props.ce
  if (!bundle) return <div className="label">Loading…</div>
  const c = bundle.config
  return (
    <>
      <CharacterBar {...props} />
      <Field label="名字">
        <input value={c.name} onChange={(e) => edit({ config: { ...c, name: e.target.value } })} />
      </Field>
      <Field label="個性" hint="寫進旁白 prompt 的 {{persona}}。存在角色資料夾的 persona.md。" wide>
        <textarea
          rows={6}
          value={bundle.persona}
          onChange={(e) => edit({ persona: e.target.value })}
        />
      </Field>
    </>
  )
}

function MemoryPage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <MemorySection
        enabled={settings.memory.enabled}
        onToggle={(enabled) => set('memory', { enabled })}
      />
      <BondSection />
    </>
  )
}

function VoiceRefPage(props: CharacterProps): React.JSX.Element {
  const { bundle, candidates, editVoice, id, reload } = props.ce
  const { settings } = props
  if (!bundle) return <div className="label">Loading…</div>
  const c = bundle.config
  const active = settings.character === id
  return (
    <>
      <CharacterBar {...props} />
      <div className="settings-grid">
        <Field label="參考音檔" hint="相對於角色資料夾，3–10 秒">
          <input
            value={c.voice.refAudio}
            onChange={(e) => editVoice({ refAudio: e.target.value })}
          />
        </Field>
        <Field label="參考音語言">
          <select
            value={c.voice.promptLang}
            onChange={(e) => editVoice({ promptLang: e.target.value as Lang })}
          >
            {LANGS.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="參考音逐字稿" hint="必須和參考音內容完全一致" wide>
        <input
          value={c.voice.promptText}
          onChange={(e) => editVoice({ promptText: e.target.value })}
        />
      </Field>
      {candidates.length > 0 && (
        <div className="candidates">
          <span className="field-label">擷取出的候選參考音</span>
          {candidates.map((cand) => {
            const current = cand.text === c.voice.promptText
            return (
              <div className="candidate" key={cand.file} data-current={current ? '1' : '0'}>
                <span className="candidate-meta">
                  {cand.seconds}s · sim {cand.sim.toFixed(2)}
                </span>
                <span className="candidate-text">{cand.text}</span>
                {current ? (
                  <span className="badge">使用中</span>
                ) : (
                  <button
                    className="btn"
                    onClick={async () => {
                      await window.api.useVoiceCandidate(id, cand.file)
                      reload(id)
                    }}
                  >
                    使用
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}
      {active && (
        <button className="btn" onClick={() => void window.api.previewVoice()}>
          試聽目前聲線
        </button>
      )}
    </>
  )
}

function LinesPage(props: CharacterProps): React.JSX.Element {
  const { bundle, editLines } = props.ce
  if (!bundle) return <div className="label">Loading…</div>
  const c = bundle.config
  return (
    <>
      <CharacterBar {...props} />
      <p className="field-hint">
        不經過 AI、立即播放的短句。每個時機可放多句，隨機挑一句。「字幕」留空時直接顯示語音文字。
      </p>
      {LINE_KEYS.map(([key, label]) => (
        <LinesEditor
          key={key}
          label={label}
          lines={c.lines[key] ?? []}
          onChange={(l) => editLines(key, l)}
        />
      ))}
    </>
  )
}

function LinesEditor(props: {
  label: string
  lines: SpokenLine[]
  onChange: (lines: SpokenLine[]) => void
}): React.JSX.Element {
  const update = (i: number, patch: Partial<SpokenLine>): void =>
    props.onChange(props.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  return (
    <div className="lines">
      <span className="field-label">{props.label}</span>
      {props.lines.map((l, i) => (
        <div className="line-row" key={i}>
          <input
            placeholder="語音"
            value={l.speech}
            onChange={(e) => update(i, { speech: e.target.value })}
          />
          <input
            placeholder="字幕"
            value={l.subtitle ?? ''}
            onChange={(e) => update(i, { subtitle: e.target.value || undefined })}
          />
          <button
            className="btn btn-quiet"
            aria-label="刪除這句"
            onClick={() => props.onChange(props.lines.filter((_, j) => j !== i))}
          >
            ✕
          </button>
        </div>
      ))}
      <button
        className="btn btn-quiet"
        onClick={() => props.onChange([...props.lines, { speech: '' }])}
      >
        ＋ 新增一句
      </button>
    </div>
  )
}

/* ---------- speech ---------- */

function SpeakingPage({ settings, set }: TabProps): React.JSX.Element {
  const v = settings.voice
  const tts = useStore((s) => s.tts)
  return (
    <>
      <Toggle
        checked={v.enabled}
        onChange={(enabled) => set('voice', { enabled })}
        label="播放語音（關閉時只顯示字幕）"
      />
      <div className="settings-grid">
        <Field label="說話語言">
          <Segmented
            label="說話語言"
            value={v.speechLang}
            options={LANGS}
            onChange={(speechLang) => set('voice', { speechLang })}
          />
        </Field>
        <Field label="字幕語言">
          <Segmented
            label="字幕語言"
            value={v.subtitleLang}
            options={[...LANGS, { value: 'off' as const, label: '關閉' }]}
            onChange={(subtitleLang) => set('voice', { subtitleLang })}
          />
        </Field>
        <Field label="字幕內容">
          <Segmented
            label="字幕內容"
            value={v.subtitleMode}
            options={[
              { value: 'translated', label: '只顯示翻譯' },
              { value: 'both', label: '翻譯＋原文' }
            ]}
            onChange={(subtitleMode) => set('voice', { subtitleMode })}
          />
        </Field>
      </div>
      <div className="settings-grid">
        <Field label={`語速 ${v.speedFactor.toFixed(2)}×`}>
          <input
            type="range"
            min={0.6}
            max={1.5}
            step={0.05}
            value={v.speedFactor}
            onChange={(e) => set('voice', { speedFactor: Number(e.target.value) })}
          />
        </Field>
        <Field
          label={`對話模式語速 ${(settings.chat.speedFactor || v.speedFactor).toFixed(2)}×`}
          hint={settings.chat.speedFactor ? '只影響對話頁面裡角色說的話' : '目前跟上面的語速相同'}
        >
          <div className="chat-speed">
            <Toggle
              checked={settings.chat.speedFactor > 0}
              onChange={(own) => set('chat', { speedFactor: own ? v.speedFactor : 0 })}
              label="單獨設定"
            />
            <input
              type="range"
              min={0.6}
              max={1.5}
              step={0.05}
              value={settings.chat.speedFactor || v.speedFactor}
              disabled={!settings.chat.speedFactor}
              onChange={(e) => set('chat', { speedFactor: Number(e.target.value) })}
            />
          </div>
        </Field>
      </div>
      <Field label="GPT-SoVITS 位址" hint={tts ? tts.detail : '尚未連線過'}>
        <input value={v.endpoint} onChange={(e) => set('voice', { endpoint: e.target.value })} />
      </Field>
      <div className="toggle-row">
        <Toggle
          checked={v.streaming}
          onChange={(streaming) => set('voice', { streaming })}
          label="串流播放（邊生成邊說，開口更快）"
        />
      </div>
      <button className="btn" onClick={() => void window.api.previewVoice()}>
        試聽
      </button>
    </>
  )
}

function DictationPage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <Toggle
        checked={settings.dictation.enabled}
        onChange={(enabled) => set('dictation', { enabled })}
        label="語音輸入（輸入框的麥克風鈕，Ctrl+M）"
      />
      <Toggle
        checked={settings.dictation.wake}
        onChange={(wake) => set('dictation', { wake })}
        label="喚醒詞：喊「嘿 角色名」開始語音輸入，講完自動送出到目前的 Session（麥克風會常駐、STT 隨 app 啟動）"
      />
      <div className="settings-grid">
        <Field label="辨識語言">
          <Segmented
            label="辨識語言"
            value={settings.dictation.language}
            options={[
              { value: 'auto', label: '自動' },
              { value: 'zh', label: '中文' },
              { value: 'en', label: '英文' }
            ]}
            onChange={(language) => set('dictation', { language })}
          />
        </Field>
        <Field label="STT 服務位址" hint="本機位址會自動啟動（見 Services）">
          <input
            value={settings.dictation.endpoint}
            onChange={(e) => set('dictation', { endpoint: e.target.value })}
          />
        </Field>
      </div>
      <div className="toggle-row">
        <Toggle
          checked={settings.dictation.polish}
          onChange={(polish) => set('dictation', { polish })}
          label="用小模型潤飾（去贅字、加標點）"
        />
        <Toggle
          checked={settings.dictation.autoSend}
          onChange={(autoSend) => set('dictation', { autoSend })}
          label="辨識完直接送出"
        />
      </div>
    </>
  )
}

function TalkPage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <p className="field-hint">
        對話模式（Ctrl+Shift+M 或輸入列的
        Talk）：說完停頓就送出，角色回答完會繼續聽；可以直接插話打斷角色。只在 app
        或桌寵有焦點時能開關。
      </p>
      <div className="settings-grid">
        <Field label="停頓多久算說完">
          <Segmented
            label="停頓多久算說完"
            value={String(settings.voice.talk.silenceMs)}
            options={[
              { value: '800', label: '0.8 秒' },
              { value: '1000', label: '1.0 秒' },
              { value: '1400', label: '1.4 秒' }
            ]}
            onChange={(v) => set('voice', { talk: { ...settings.voice.talk, silenceMs: +v } })}
          />
        </Field>
        <Field label="沒聲音多久自動關閉">
          <Segmented
            label="沒聲音多久自動關閉"
            value={String(settings.voice.talk.idleOffSec)}
            options={[
              { value: '30', label: '30 秒' },
              { value: '60', label: '1 分' },
              { value: '180', label: '3 分' }
            ]}
            onChange={(v) => set('voice', { talk: { ...settings.voice.talk, idleOffSec: +v } })}
          />
        </Field>
      </div>
      <div className="toggle-row">
        <Toggle
          checked={settings.voice.talk.bargeIn}
          onChange={(bargeIn) => set('voice', { talk: { ...settings.voice.talk, bargeIn } })}
          label="可以插話打斷角色（用喇叭時若常被自己的聲音打斷，請關掉或改用耳機）"
        />
        <Toggle
          checked={settings.voice.talk.voiceApprovals}
          onChange={(voiceApprovals) =>
            set('voice', { talk: { ...settings.voice.talk, voiceApprovals } })
          }
          label="用語音回答權限請求（allow／deny／explain、可以／不要；刪除、git push、sudo 等仍要點擊）"
        />
      </div>
    </>
  )
}

function ServicesPage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <ServicesControl />
      <div className="toggle-row">
        <Toggle
          checked={settings.services.autoStart.tts}
          onChange={(tts) =>
            set('services', { autoStart: { ...settings.services.autoStart, tts } })
          }
          label="開啟 app 時自動啟動 TTS"
        />
        <Toggle
          checked={settings.services.autoStart.stt}
          onChange={(stt) =>
            set('services', { autoStart: { ...settings.services.autoStart, stt } })
          }
          label="開啟 app 時自動啟動 STT（否則第一次語音輸入時才啟動）"
        />
      </div>
      <LlmSection settings={settings} set={set} />
    </>
  )
}

/**
 * Gemini API key and model for the app's own small calls (narration, memory, translation,
 * Objective…). The key goes to main and is stored encrypted; the renderer only sees a hint.
 */
function LlmSection({ settings, set }: TabProps): React.JSX.Element {
  const l = settings.llm
  const [status, setStatus] = useState<LlmKeyStatus | null>(null)
  const [draft, setDraft] = useState('')
  const [models, setModels] = useState<{ id: string; name: string }[]>([])
  const [modelErr, setModelErr] = useState('')
  const [test, setTest] = useState<LlmTestResult | 'running' | null>(null)
  const [rev, setRev] = useState(0)

  useEffect(() => {
    let live = true
    void window.api.llmKeyStatus().then((s) => {
      if (!live) return
      setStatus(s)
      if (!s.set) return
      window.api.llmModels().then(
        (m) => live && (setModels(m), setModelErr('')),
        (err) => live && setModelErr(errText(err))
      )
    })
    return () => {
      live = false
    }
  }, [rev])

  const saveKey = async (key: string): Promise<void> => {
    setStatus(await window.api.llmSetKey(key))
    setDraft('')
    setTest(null)
    setRev((r) => r + 1)
  }
  const runTest = async (): Promise<void> => {
    setTest('running')
    setTest(await window.api.llmTest())
  }
  const retired = settings.claude.retired
  const active = l.provider === 'gemini' || retired || (l.provider === 'auto' && !!status?.set)
  const known = models.some((m) => m.id === l.model)
  const usingLabel = active
    ? status?.set
      ? l.fallback
        ? 'Gemini API（失敗時備援 OpenCode / 本地模型）'
        : 'Gemini API'
      : l.fallback
        ? 'OpenCode 免費模型 / 本地模型（尚未設 Gemini key）'
        : 'Gemini API（尚未設定 key）'
    : 'Claude'

  return (
    <>
      <h2 className="settings-h2">小模型 · Small model</h2>
      <p className="field-hint llm-note">
        旁白、Objective、章節卡、記憶整理、日記、翻譯、commit 訊息等 app 自己的呼叫。目前使用：
        <b>{usingLabel}</b>
      </p>
      <div className="settings-grid">
        <Field
          label="來源 · Provider"
          hint={
            retired
              ? 'Claude 已停用；優先使用 Gemini，無法呼叫時改用下方備援'
              : '自動：設定了 Gemini key 就用 Gemini，否則用 Claude'
          }
          wide
        >
          <Segmented
            label="Provider"
            value={retired && l.provider === 'claude' ? 'auto' : l.provider}
            options={[
              { value: 'auto', label: '自動' },
              { value: 'gemini', label: 'Gemini' },
              ...(retired ? [] : [{ value: 'claude' as const, label: 'Claude' }])
            ]}
            onChange={(provider) => set('llm', { provider })}
          />
        </Field>
        <Field
          label="Gemini API key"
          hint={
            status?.set
              ? `已設定 ${status.hint}（${status.source === 'env' ? '環境變數 GEMINI_API_KEY' : status.encrypted ? '以系統金鑰圈加密' : '純文字檔，僅本人可讀'}）`
              : '到 Google AI Studio（aistudio.google.com）免費申請'
          }
          wide
        >
          <div className="field-row">
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={status?.set ? '輸入新的 key 以取代' : 'AIza…'}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={!draft.trim()}
              onClick={() => void saveKey(draft)}
            >
              儲存
            </button>
            {status?.source === 'stored' && (
              <button
                type="button"
                className="btn btn-quiet"
                data-danger="1"
                onClick={() => void saveKey('')}
              >
                移除
              </button>
            )}
          </div>
        </Field>
        <Field
          label="Gemini 模型"
          hint={
            modelErr ||
            '預設用 Flash-Lite（與對話頁的 Flash 分開計算免費額度）；忙碌或下架時自動換其他模型'
          }
        >
          <select value={l.model} onChange={(e) => set('llm', { model: e.target.value })}>
            <option value="">自動（最新 Flash-Lite）</option>
            {l.model && !known && <option value={l.model}>{l.model}（自訂）</option>}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </Field>
        <Field
          label="測試"
          hint={
            test === 'running'
              ? '呼叫中…'
              : test
                ? test.ok
                  ? `OK · ${test.model} · ${test.ms} ms`
                  : `失敗：${test.error}`
                : '用目前的 key 與模型送一次極短的請求'
          }
        >
          <button
            type="button"
            className="btn"
            disabled={!status?.set || test === 'running'}
            onClick={() => void runTest()}
          >
            測試連線
          </button>
        </Field>
        <Field
          label="自動備援 · Fallback"
          hint="Gemini 額度用完或過載時，先改用 OpenCode 免費模型，再不行才用已載入的本地模型（不會主動啟動本地模型）"
          wide
        >
          <Toggle
            checked={l.fallback}
            onChange={(fallback) => set('llm', { fallback })}
            label={l.fallback ? '啟用備援' : '停用備援'}
          />
        </Field>
        {l.fallback && (
          <Field label="OpenCode 備援模型" hint="留空＝自動挑一個可用的免費模型（-free）" wide>
            <input
              value={l.opencodeModel}
              placeholder="opencode/deepseek-v4.1-flash-free"
              spellCheck={false}
              onChange={(e) => set('llm', { opencodeModel: e.target.value.trim() })}
            />
          </Field>
        )}
      </div>
    </>
  )
}

/* ---------- sound ---------- */

/** Every volume in one place: her voice, the music and the interface sounds. */
function VolumePage({ settings, set }: TabProps): React.JSX.Element {
  const music = useStore((s) => s.music)
  const v = settings.voice
  const sfx = settings.ui.sfx
  const who = useStore((s) => s.characterName)
  const pct = (x: number): string => `${Math.round(x * 100)}%`
  return (
    <>
      <h2 className="settings-h2">{who}</h2>
      <div className="settings-grid sound-row">
        <Field label={`語音音量 ${pct(v.volume)}`} hint="角色說話、旁白、朗讀">
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={v.volume}
            onChange={(e) => set('voice', { volume: Number(e.target.value) })}
          />
        </Field>
        <button className="btn sound-test" onClick={() => void window.api.previewVoice()}>
          試聽
        </button>
      </div>

      <h2 className="settings-h2">Music</h2>
      <div className="settings-grid sound-row">
        <Field
          label={`音樂音量 ${pct(settings.music.volume)}`}
          hint="背景音樂（播放器在 Scene 分頁和舞台左上角）"
        >
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={settings.music.volume}
            onChange={(e) => set('music', { volume: +e.target.value })}
          />
        </Field>
        <button className="btn sound-test" onClick={() => void window.api.musicControl('toggle')}>
          {music?.playing ? '暫停' : '播放'}
        </button>
      </div>
      <Toggle
        checked={settings.music.duck}
        onChange={(duck) => set('music', { duck })}
        label={`${who} 說話時降低音樂音量`}
      />

      <h2 className="settings-h2">Interface sounds</h2>
      <div className="settings-grid sound-row">
        <Field
          label={`介面音效音量 ${pct(sfx.volume)}`}
          hint="游標經過、點擊、面板開關、完成、警示"
        >
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={sfx.volume}
            disabled={!sfx.enabled}
            onChange={(e) => set('ui', { sfx: { ...sfx, volume: +e.target.value } })}
          />
        </Field>
        <button className="btn sound-test" disabled={!sfx.enabled} onClick={() => play('complete')}>
          試聽
        </button>
      </div>
      <Toggle
        checked={sfx.enabled}
        onChange={(enabled) => set('ui', { sfx: { ...sfx, enabled } })}
        label="播放介面音效（仿遊戲選單）"
      />
    </>
  )
}

/** The reminder alarm: its loudness and which sound it is */
function AlarmPage({ settings, set }: TabProps): React.JSX.Element {
  const alarm = settings.ui.alarm
  const [available, setAvailable] = useState<string[] | null>(null)
  useEffect(() => {
    void availableAlarmSounds().then(setAvailable)
  }, [])
  const sounds = ALARM_SOUNDS.filter((s) => !available || available.includes(s.id))
  const current = ALARM_SOUNDS.some((s) => s.id === alarm.sound) ? alarm.sound : 'chime'
  return (
    <>
      <div className="settings-grid sound-row">
        <Field
          label={`提醒鈴聲音量 ${Math.round(alarm.volume * 100)}%`}
          hint="獨立於介面音效；關掉介面音效時鈴聲照樣會響。響鈴後約 30 秒內會逐漸變大"
        >
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={alarm.volume}
            onChange={(e) => set('ui', { alarm: { ...alarm, volume: +e.target.value } })}
          />
        </Field>
      </div>
      <div className="alarm-list" role="radiogroup" aria-label="提醒鈴聲">
        {sounds.map((s) => (
          <div className="alarm-row" key={s.id} data-current={current === s.id ? '1' : undefined}>
            <button
              className="alarm-pick"
              role="radio"
              aria-checked={current === s.id}
              onClick={() => {
                set('ui', { alarm: { ...alarm, sound: s.id } })
                previewAlarm(s.id)
              }}
            >
              <span className="alarm-dot" aria-hidden="true" />
              <span className="alarm-name">{s.name}</span>
              <span className="field-hint">{s.zh}</span>
              {s.file && <span className="label alarm-tag">Recorded</span>}
            </button>
            <button className="btn sound-test" onClick={() => previewAlarm(s.id)}>
              試聽
            </button>
          </div>
        ))}
      </div>
      <p className="field-hint">
        想加自己的鈴聲：用 services/sfx/import-alarms.sh 轉成 ogg 放進 characters/_shared/sfx（檔名
        alarm-ringtone / alarm-phone / alarm-rapid）。
      </p>
    </>
  )
}

/* ---------- display ---------- */

/** Thumbnail of a scene: its photo, or the colours it paints */
function sceneThumb(id: BuiltinSceneId): React.CSSProperties {
  const look = SCENE_LOOKS[id]
  if (look.colors)
    return {
      background: `radial-gradient(circle at 50% 42%, ${look.colors[0]}, ${look.colors[1]} 78%)`
    }
  if (id === 'window-light')
    return {
      background:
        'linear-gradient(90deg, #fff 0%, #b9cedd 14%, #fff 26%, #dfeaf2 46%, #eef4f8 60%, #fff 72%, #b6cad8 82%, #f8fbff 94%)'
    }
  if (id === 'space-station')
    return {
      background: `radial-gradient(circle at 70% 160%, #6aa0d8 0 45%, #1a3a6a 46%, #02040a 60%)`
    }
  return { backgroundImage: `url(${sceneUrl(id, 'thumb.jpg')})` }
}

/** Show a background and open its Adjust panel on the stage (Settings steps aside). */
function adjustScene(id: SceneId, set: TabProps['set']): void {
  set('ui', { scene: id })
  const st = useStore.getState()
  st.setSettingsOpen(false)
  st.setSceneAdjust(id)
}

function AdjustButton({ id, set }: { id: SceneId; set: TabProps['set'] }): React.JSX.Element {
  return (
    <button
      type="button"
      className="btn-quiet"
      onClick={() => adjustScene(id, set)}
      title="Turn / move it behind her / 調整方位與位置"
    >
      Adjust
    </button>
  )
}

function AppearancePage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <div className="settings-grid">
        <Field
          label="主題"
          hint="跟隨系統：照桌面（COSMIC）的深淺色切換；深色用 Tokyo Night 配色。舞台上的文字仍依場景明暗調整"
        >
          <Segmented
            label="主題"
            value={settings.ui.theme}
            options={[
              { value: 'system', label: '跟隨系統' },
              { value: 'light', label: '淺色' },
              { value: 'dark', label: '深色' }
            ]}
            onChange={(theme) => set('ui', { theme })}
          />
        </Field>
      </div>
      <Toggle
        checked={settings.ui.glass}
        onChange={(glass) => set('ui', { glass })}
        label="毛玻璃效果（浮在舞台上的卡片、選單、抽屜與對話框半透明並模糊背景；關閉改為實心，較省 GPU）"
      />
    </>
  )
}

function BackgroundPage({ settings, set }: TabProps): React.JSX.Element {
  const who = useStore((s) => s.characterName)
  const group = (g: 'place' | 'color'): React.JSX.Element => (
    <div className="scene-grid">
      {SCENES.filter((x) => x.group === g).map((x) => {
        const card = (
          <button
            key={x.id}
            type="button"
            className="scene-card"
            aria-pressed={settings.ui.scene === x.id}
            onClick={() => set('ui', { scene: x.id })}
            title={x.zh}
          >
            <span className="scene-thumb" style={sceneThumb(x.id)} />
            <span className="label">{x.name}</span>
          </button>
        )
        return canAdjustScene(x.id) ? (
          <div key={x.id} className="scan-card">
            {card}
            <span className="scan-actions">
              <AdjustButton id={x.id} set={set} />
            </span>
          </div>
        ) : (
          card
        )
      })}
    </div>
  )
  return (
    <>
      <p className="field-hint">{who} 身後的場景，切換時有掃描轉場；也可以直接說「換到咖啡廳」。</p>
      {group('place')}
      <h2 className="settings-h2">3D scans</h2>
      <ScanCards settings={settings} set={set} />
      <h2 className="settings-h2">Colours</h2>
      {group('color')}
    </>
  )
}

/** Thumbnail of a 3D scan: saved the first time it was shown, or a wireframe mark */
const scanThumb = (s: SplatScene): React.CSSProperties =>
  s.thumb
    ? { backgroundImage: `url(scene://splats/${splatSlug(s.id)}/thumb.jpg?v=${s.thumb})` }
    : {}

/** Gaussian-splat scenes in ~/AI_Avatar/Scenes: pick, flip, remove, import */
function ScanCards({ settings, set }: TabProps): React.JSX.Element {
  const scans = useStore((s) => s.splatScenes)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Big files are turned into a streamed LoD first (minutes): show how long it has taken.
  const [busyFor, setBusyFor] = useState(0)
  useEffect(() => {
    if (!busy) return
    const t0 = Date.now()
    const timer = window.setInterval(() => setBusyFor(Math.round((Date.now() - t0) / 1000)), 1000)
    return () => {
      window.clearInterval(timer)
      setBusyFor(0)
    }
  }, [busy])
  useEffect(() => void window.api.scenesList(), [])
  const fail = (err: unknown): void =>
    useStore.getState().pushToast({ label: '3D SCAN', detail: errText(err), tone: 'alert' })
  const importScan = async (): Promise<void> => {
    setBusy(true)
    try {
      const scan = await window.api.scenesImport()
      if (scan) set('ui', { scene: scan.id })
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }
  const flip = async (scan: SplatScene): Promise<void> => {
    try {
      const meta = await window.api.scenesMeta(scan.id)
      // A new orientation needs a new placement (and thumbnail): worked out again on load.
      await window.api.scenesUpdate(scan.id, {
        flip: !(meta?.flip ?? true),
        position: undefined,
        yaw: undefined,
        scale: undefined
      })
      if (settings.ui.scene === scan.id) useStore.getState().reloadScene()
      else set('ui', { scene: scan.id })
    } catch (err) {
      fail(err)
    }
  }
  const remove = (scan: SplatScene): void => {
    if (confirm !== scan.id) return setConfirm(scan.id)
    setConfirm(null)
    void window.api.scenesRemove(scan.id).catch(fail)
  }
  return (
    <>
      <div className="scene-grid">
        {scans.map((x) => (
          <div key={x.id} className="scan-card" onMouseLeave={() => setConfirm(null)}>
            <button
              type="button"
              className="scene-card"
              aria-pressed={settings.ui.scene === x.id}
              onClick={() => set('ui', { scene: x.id })}
              title={[x.zh ?? x.name, x.credit].filter(Boolean).join('\n')}
            >
              <span
                className="scene-thumb scan-thumb"
                data-empty={x.thumb ? '0' : '1'}
                style={scanThumb(x)}
              />
              <span className="label">{x.name}</span>
            </button>
            <span className="scan-actions">
              <AdjustButton id={x.id} set={set} />
              <button
                type="button"
                className="btn-quiet"
                onClick={() => void flip(x)}
                title="Turn the scan upside down / 上下翻轉"
              >
                Flip
              </button>
              <button
                type="button"
                className="btn-quiet"
                data-danger={confirm === x.id ? '1' : '0'}
                onClick={() => remove(x)}
                title="Delete its folder / 刪除資料夾"
              >
                {confirm === x.id ? 'Remove?' : 'Remove'}
              </button>
            </span>
          </div>
        ))}
        <button
          type="button"
          className="scene-card scan-import"
          disabled={busy}
          onClick={() => void importScan()}
        >
          <span className="scene-thumb">+</span>
          <span className="label">
            {!busy
              ? 'Import splat…'
              : busyFor < 5
                ? 'Importing…'
                : `Building LoD… ${formatDuration(busyFor * 1000)}`}
          </span>
        </button>
      </div>
      <p className="field-hint">
        Gaussian splatting 掃描（.spz / .ply / .splat / .ksplat / .sog），存在
        <button
          type="button"
          className="scan-folder"
          onClick={() => void window.api.scenesOpenFolder()}
        >
          ~/AI_Avatar/Scenes
        </button>
        ；範例可用 services/scenes/fetch-splats.sh 下載。位置不對可以改資料夾裡的 scene.json。
      </p>
    </>
  )
}

function LibraryPage({ settings }: TabProps): React.JSX.Element {
  const music = useStore((s) => s.music)
  const [lib, setLib] = useState<MusicLibrary | null>(null)
  const [cat, setCat] = useState<string>('')
  const folder = settings.music.folder
  const rescan = (): void => void window.api.musicLibrary().then(setLib)
  useEffect(rescan, [folder])
  const tracks = (lib?.tracks ?? []).filter((t) => !cat || t.category === cat)
  const playTrack = (track: string): void =>
    void window.api
      .musicPlay({ track })
      .catch((err) =>
        useStore.getState().pushToast({ label: 'MUSIC', detail: errText(err), tone: 'alert' })
      )
  return (
    <>
      <div className="music-folder">
        <span className="path-value">{folder}</span>
        <button
          className="btn"
          onClick={() => void window.api.musicPickFolder().then((d) => d && rescan())}
        >
          Choose…
        </button>
        <button className="btn" onClick={() => void window.api.musicOpenFolder()}>
          Open folder
        </button>
        <button className="btn" onClick={rescan}>
          Rescan
        </button>
      </div>
      <p className="field-hint">
        每個子資料夾是一個分類（例如 Piano、Chill）；支援
        mp3、ogg、m4a、flac、wav、opus。角色會模糊搜尋曲名和分類。
      </p>
      <div className="settings-grid">
        <Field label="播放順序">
          <Segmented
            label="播放順序"
            value={settings.music.mode}
            options={[
              { value: 'order', label: '照順序' },
              { value: 'shuffle', label: '隨機' }
            ]}
            onChange={(mode) => void window.api.musicSetMode(mode)}
          />
        </Field>
        <Field label="分類">
          <Segmented
            label="分類"
            value={cat}
            options={[
              { value: '', label: `全部 ${lib?.tracks.length ?? 0}` },
              ...(lib?.categories ?? [])
                .filter((c) => c.name)
                .map((c) => ({ value: c.name, label: `${c.name} ${c.count}` }))
            ]}
            onChange={setCat}
          />
        </Field>
      </div>
      {lib && !lib.tracks.length ? (
        <p className="drawer-empty">資料夾裡還沒有音樂。</p>
      ) : (
        <ul className="track-list">
          {tracks.map((t) => (
            <li key={t.id}>
              <button
                className="track-row"
                aria-current={music?.track?.id === t.id}
                onClick={() => playTrack(t.id)}
                title={t.id}
              >
                <span aria-hidden="true">
                  {music?.track?.id === t.id && music.playing ? '▶' : '♪'}
                </span>
                <span className="track-title">{t.title}</span>
                <span className="label">{t.category}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="plan-actions">
        <button
          className="btn btn-primary"
          disabled={!tracks.length}
          onClick={() =>
            void window.api
              .musicPlay(cat ? { category: cat } : {})
              .catch((err) =>
                useStore
                  .getState()
                  .pushToast({ label: 'MUSIC', detail: errText(err), tone: 'alert' })
              )
          }
        >
          Play {cat || 'all'}
        </button>
        <button
          className="btn"
          disabled={!music?.track}
          onClick={() => void window.api.musicControl('stop')}
        >
          Stop
        </button>
      </div>
    </>
  )
}

function AvatarPage({ settings, set }: TabProps): React.JSX.Element {
  const v = settings.voice
  return (
    <>
      <div className="settings-grid">
        <Field
          label="嘴型"
          hint="音素：依辨識出的音素對嘴（含閉唇、咬唇、舌頭），需要 STT 服務、英文語音，服務沒開時自動改用頻譜；頻譜：從聲音推估母音；音量：只開合"
        >
          <Segmented
            label="嘴型"
            value={v.lipSync}
            options={[
              { value: 'phonemes', label: '音素' },
              { value: 'visemes', label: '頻譜' },
              { value: 'volume', label: '音量' }
            ]}
            onChange={(lipSync) => set('voice', { lipSync })}
          />
        </Field>
      </div>
      <Toggle
        checked={settings.ui.showModel}
        onChange={(showModel) => set('ui', { showModel })}
        label="顯示 3D 模型（關閉後桌面和 Pet 都不顯示角色；場景、語音、字幕和其他介面照常）"
      />
      <Toggle
        checked={settings.ui.followCursor}
        onChange={(followCursor) => set('ui', { followCursor })}
        label="視線跟隨滑鼠（閒置時眼睛和頭會看向游標）"
      />
    </>
  )
}

function CyberLifePage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <Toggle
        checked={settings.ui.dbh.boot}
        onChange={(boot) => set('ui', { dbh: { ...settings.ui.dbh, boot } })}
        label="開機與關機畫面（開 app 時的 CyberLife 開機序列、關閉時角色的告別）"
      />
      <div className="boot-sound-row">
        <Toggle
          checked={settings.ui.dbh.bootSound}
          disabled={!settings.ui.dbh.boot}
          onChange={(bootSound) => set('ui', { dbh: { ...settings.ui.dbh, bootSound } })}
          label="開機與關機音效（音量跟「介面音效音量」，不受介面音效開關影響）"
        />
        <button
          className="btn sound-test"
          disabled={!settings.ui.dbh.bootSound}
          onClick={() => playBoot('boot', settings.ui.sfx.volume)}
        >
          試聽開機
        </button>
        <button
          className="btn sound-test"
          disabled={!settings.ui.dbh.bootSound}
          onClick={() => playBoot('shutdown', settings.ui.sfx.volume)}
        >
          試聽關機
        </button>
      </div>
      <Toggle
        checked={settings.ui.dbh.chapterCards}
        onChange={(chapterCards) => set('ui', { dbh: { ...settings.ui.dbh, chapterCards } })}
        label="章節卡（新的 Work session 第一則訊息時顯示章節標題）"
      />
      <Toggle
        checked={settings.ui.dbh.notices}
        onChange={(notices) => set('ui', { dbh: { ...settings.ui.dbh, notices } })}
        label="關係與軟體不穩定度的 ▲▼ 提示"
      />
    </>
  )
}

/** Settings → Controller: live diagram, bindings (rebind by pressing a button), rumble. */
function GamepadPage({ settings, set }: TabProps): React.JSX.Element {
  const g = settings.ui.gamepad
  const pad = useStore((s) => s.pad)
  const frame = usePadFrame()
  const [waiting, setWaiting] = useState<PadAction | null>(null)
  const put = (patch: Partial<AppSettings['ui']['gamepad']>): void =>
    set('ui', { gamepad: { ...g, ...patch } })
  const bindings = { ...DEFAULT_BINDINGS, ...g.bindings }

  // Rebinding: the next button press goes to the action (a button already in use swaps).
  useEffect(() => {
    if (!waiting) return
    captureNext((button) => {
      const next = { ...bindings }
      const other = (Object.keys(next) as PadAction[]).find(
        (a) => a !== waiting && next[a] === button
      )
      if (other) next[other] = next[waiting]
      next[waiting] = button
      put({ bindings: next })
      setWaiting(null)
    })
    const cancel = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setWaiting(null)
    }
    window.addEventListener('keydown', cancel, true)
    const t = setTimeout(() => setWaiting(null), 10_000)
    return () => {
      captureNext(null)
      clearTimeout(t)
      window.removeEventListener('keydown', cancel, true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting])

  return (
    <>
      <div className="pad-status">
        <span className="label">{pad ? 'Connected' : 'No controller'}</span>
        <span>
          {pad
            ? `${pad.name}${pad.mapping === 'standard' ? '' : '（非標準配置，已自動對應）'}`
            : '接上手把後按任一鍵（Chromium 要等第一次按鍵才看得到手把）；app 在背景時手把不作用。'}
        </span>
      </div>
      <PadDiagram frame={frame} />
      <Toggle
        checked={g.enabled}
        onChange={(enabled) => put({ enabled })}
        label="使用遊戲手把（方向鍵／左搖桿移動焦點，右搖桿捲動或轉動鏡頭）"
      />

      <h2 className="settings-h2">Buttons</h2>
      <div className="pad-binds">
        {PAD_ACTIONS.map((a) => (
          <div key={a.id} className="pad-bind" data-waiting={waiting === a.id ? '1' : '0'}>
            <span className="pad-bind-name">{a.label}</span>
            <span className="field-hint pad-bind-hint">{a.hint}</span>
            <span className="pad-bind-button" title={buttonName(bindings[a.id])}>
              <PadGlyph button={bindings[a.id]} size={26} />
              <span className="pad-bind-key">{buttonName(bindings[a.id])}</span>
            </span>
            <button
              className="btn"
              disabled={!pad}
              onClick={() => setWaiting((w) => (w === a.id ? null : a.id))}
            >
              {waiting === a.id ? '請按手把上的按鈕…' : '重新綁定'}
            </button>
          </div>
        ))}
      </div>
      <div className="pad-presets">
        <button className="btn" onClick={() => put({ bindings: { ...DEFAULT_BINDINGS } })}>
          恢復預設（Xbox 配置）
        </button>
        <button className="btn" onClick={() => put({ bindings: { ...NINTENDO_BINDINGS } })}>
          Nintendo 配置（A/B 互換）
        </button>
      </div>
      <p className="field-hint">
        方向鍵（D-pad）固定用來移動焦點；權限轉盤開著時改為選方向。按「重新綁定」後按手把上的鍵，若該鍵已有其他功能則兩者互換；Esc
        取消。
      </p>

      <h2 className="settings-h2">Sticks</h2>
      <div className="settings-grid">
        <Field label={`右搖桿速度 ${g.stickSpeed.toFixed(1)}×`}>
          <input
            type="range"
            min={0.4}
            max={2.5}
            step={0.1}
            value={g.stickSpeed}
            onChange={(e) => put({ stickSpeed: Number(e.target.value) })}
          />
        </Field>
      </div>
      <Toggle
        checked={g.invertY}
        onChange={(invertY) => put({ invertY })}
        label="反轉右搖桿上下（捲動與鏡頭）"
      />

      <h2 className="settings-h2">Rumble</h2>
      <div className="settings-grid sound-row">
        <Field label={`震動強度 ${Math.round(g.rumble.strength * 100)}%`}>
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={g.rumble.strength}
            disabled={!g.rumble.enabled}
            onChange={(e) => put({ rumble: { ...g.rumble, strength: Number(e.target.value) } })}
          />
        </Field>
        <button
          className="btn sound-test"
          disabled={!pad}
          onClick={() => rumble(400, 0.9, 0.7, true)}
        >
          測試震動
        </button>
      </div>
      <Toggle
        checked={g.rumble.enabled}
        onChange={(enabled) => put({ rumble: { ...g.rumble, enabled } })}
        label="震動（權限請求、提醒鈴響時也會震）"
      />
      <Toggle
        checked={g.rumble.press}
        disabled={!g.rumble.enabled}
        onChange={(press) => put({ rumble: { ...g.rumble, press } })}
        label="按按鈕時短震"
      />
      <Toggle
        checked={g.rumble.speech}
        disabled={!g.rumble.enabled}
        onChange={(speech) => put({ rumble: { ...g.rumble, speech } })}
        label="角色說話時跟著聲音震動"
      />
    </>
  )
}

function PetPage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <div className="settings-grid">
        <Field label="桌寵大小" hint="固定大小的視窗，平鋪視窗管理員才會讓它浮動">
          <Segmented
            label="桌寵大小"
            value={PET_SIZES.find((p) => p.width === settings.ui.pet.width)?.value ?? 'm'}
            options={PET_SIZES.map((p) => ({ value: p.value, label: p.label }))}
            onChange={(v) => {
              const p = PET_SIZES.find((x) => x.value === v)!
              set('ui', { pet: { width: p.width, height: p.height } })
            }}
          />
        </Field>
      </div>
      <div className="toggle-row">
        <button className="btn" onClick={() => void window.api.togglePet(true)}>
          開啟桌寵模式（Ctrl+P）
        </button>
      </div>
      <p className="field-hint">
        縮成只有角色、字幕和輸入框的透明小視窗，拖曳角色可以移動；系統匣圖示也能切換。Wayland 不允許
        app 自己置頂：在 COSMIC 對桌寵上方那條橫列按右鍵，勾選「Sticky
        window」（每次開桌寵都要重設）。
      </p>
    </>
  )
}

/* ---------- claude ---------- */

/** Applies the Claude Code / chat / study settings to the open page (they only act on a new session) */
function ApplyBar(): React.JSX.Element {
  const busy = useStore((s) => s.busy)
  const [restarted, setRestarted] = useState(false)
  return (
    <>
      <p className="notice">這一頁的變更在「開始新對話」後生效。</p>
      <div className="settings-actions">
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            // Let the debounced save land first so the new session reads it.
            await new Promise((r) => setTimeout(r, 450))
            await window.api.applyExtensions()
            setRestarted(true)
          }}
        >
          套用到目前頁面
        </button>
        {restarted && <span className="field-hint">已用新設定重新啟動目前頁面（對話保留）</span>}
      </div>
    </>
  )
}

function ClaudePage({ settings, set }: TabProps): React.JSX.Element {
  const c = settings.claude
  const a = settings.agents
  const effectiveEngine: WorkEngine = c.retired && a.engine === 'claude' ? 'agy' : a.engine
  return (
    <>
      <h2 className="settings-h2">工作與研讀代理 · Coding agents</h2>
      <div className="settings-grid">
        <Field
          label="預設引擎 · Default engine"
          hint="新的 Work 與 Study 頁預設使用的代理；每一頁也可以在 Model 旁邊單獨切換並帶入原本的對話"
          wide
        >
          <Segmented
            label="Default engine"
            value={effectiveEngine}
            options={[
              { value: 'agy', label: 'Antigravity' },
              { value: 'opencode', label: 'OpenCode' },
              { value: 'omp', label: 'OMP（本地）' },
              ...(c.retired ? [] : [{ value: 'claude' as const, label: 'Claude Code' }])
            ]}
            onChange={(engine) => set('agents', { engine })}
          />
        </Field>
        <Field label="預設權限模式 · Permission mode" hint="新開 Work 頁的初始權限模式">
          <select
            value={c.defaultPermissionMode}
            onChange={(e) =>
              set('claude', { defaultPermissionMode: e.target.value as PermissionMode })
            }
          >
            <option value="default">逐步確認（Ask）</option>
            <option value="acceptEdits">自動接受編輯（Accept Edits）</option>
            <option value="plan">只做規劃（Plan）</option>
            <option value="auto">自動判斷（Auto）</option>
            <option value="bypassPermissions">略過所有權限（Bypass）</option>
          </select>
        </Field>
        <Field label="預設專案資料夾 · Default folder" hint="留空時用 AVATAR_CWD 或家目錄" wide>
          <div className="input-with-button">
            <input
              value={c.defaultCwd}
              onChange={(e) => set('claude', { defaultCwd: e.target.value })}
            />
            <button
              className="btn"
              onClick={async () => {
                const dir = await window.api.pickDirectory()
                if (dir) set('claude', { defaultCwd: dir })
              }}
            >
              選擇…
            </button>
          </div>
        </Field>
        <Field label="Antigravity 指令" hint="留空＝自動找 agy">
          <input
            value={a.agy}
            placeholder="agy"
            spellCheck={false}
            onChange={(e) => set('agents', { agy: e.target.value.trim() })}
          />
        </Field>
        <Field label="OpenCode 指令" hint="留空＝自動找 opencode">
          <input
            value={a.opencode}
            placeholder="opencode"
            spellCheck={false}
            onChange={(e) => set('agents', { opencode: e.target.value.trim() })}
          />
        </Field>
        <Field label="OMP 指令" hint="留空＝自動找 omp">
          <input
            value={a.omp}
            placeholder="omp"
            spellCheck={false}
            onChange={(e) => set('agents', { omp: e.target.value.trim() })}
          />
        </Field>
      </div>

      <h2 className="settings-h2">Claude Code</h2>
      <div className="settings-grid">
        <Field
          label="不再使用 Claude · Claude retired"
          hint="訂閱結束後打開：原本在 Claude 上的工作頁與 Study 頁改用上方預設引擎並帶入原本的對話，Chat 與小模型不再選 Claude，各選單也不再顯示 Claude。隨時可關掉切回。"
          wide
        >
          <Toggle
            checked={c.retired}
            onChange={(retired) => set('claude', { retired })}
            label={c.retired ? '已停用 Claude' : '仍在使用 Claude'}
          />
        </Field>
      </div>
      {!c.retired && (
        <>
          <ApplyBar />
          <div className="settings-grid">
            <Field label="Claude 預設模型" hint="只套用於 Claude Code 頁面；留空使用預設">
              <ModelSelect
                value={c.model}
                empty="Claude Code 預設"
                onChange={(model) => set('claude', { model })}
              />
            </Field>
          </div>
          <Field
            label="Claude 附加 system prompt"
            hint="只套用於 Claude Code 頁面，接在內建 system prompt 之後，例如語言、回覆風格、專案慣例"
            wide
          >
            <textarea
              className="mono"
              rows={10}
              value={c.appendSystemPrompt}
              onChange={(e) => set('claude', { appendSystemPrompt: e.target.value })}
            />
          </Field>
        </>
      )}
    </>
  )
}

function ChatStudyPage({ settings, set }: TabProps): React.JSX.Element {
  const retired = settings.claude.retired
  return (
    <>
      <ApplyBar />
      <h2 className="settings-h2">Chat mode</h2>
      <div className="settings-grid">
        <Field
          label="回覆來源 · Source"
          hint={`新的對話頁預設由誰回答；每一頁也可以在 Model 旁邊單獨切換。自動＝有 Gemini key 就用 Gemini，否則${retired ? '本地模型' : ' Claude'}`}
          wide
        >
          <Segmented
            label="Chat source"
            value={retired && settings.chat.source === 'claude' ? 'auto' : settings.chat.source}
            options={[
              { value: 'auto', label: '自動' },
              { value: 'gemini', label: 'Gemini' },
              ...(retired ? [] : [{ value: 'claude' as const, label: 'Claude' }]),
              { value: 'local', label: '本地模型' }
            ]}
            onChange={(source) => set('chat', { source })}
          />
        </Field>
        <Field
          label="Gemini 對話模型"
          hint="留空＝最新的 Flash（與小模型的 Flash-Lite 分開計算免費額度）"
        >
          <input
            value={settings.chat.geminiModel}
            placeholder="gemini-3.5-flash"
            spellCheck={false}
            onChange={(e) => set('chat', { geminiModel: e.target.value.trim() })}
          />
        </Field>
        <Field label="本地模型 · Local model" hint="llm-ctl 登記的 id（qwen4、qwen38…）">
          <input
            value={settings.local.model}
            spellCheck={false}
            onChange={(e) => set('local', { model: e.target.value.trim() })}
          />
        </Field>
        <Field label="本地端點 · Local endpoint" hint="OpenAI 相容的 /v1 位址">
          <input
            value={settings.local.endpoint}
            spellCheck={false}
            onChange={(e) => set('local', { endpoint: e.target.value.trim() })}
          />
        </Field>
        {!retired && (
          <>
            <Field
              label="Claude 對話模型 · Chat model"
              hint="只在來源為 Claude 時使用；留空＝同 Claude Code 模型"
            >
              <ModelSelect
                value={settings.chat.model}
                empty="同 Claude Code"
                onChange={(model) => set('chat', { model })}
              />
            </Field>
            <Field
              label="Claude 對話 effort · Chat effort"
              hint="只套用於 Claude 對話頁；Gemini 頁請在對話頁下方切換"
            >
              <Segmented
                label="Chat effort"
                value={settings.chat.effort || 'same'}
                options={[
                  { value: 'same', label: 'Same' },
                  { value: 'low', label: 'Low' },
                  { value: 'medium', label: 'Med' },
                  { value: 'high', label: 'High' }
                ]}
                onChange={(v) =>
                  set('chat', { effort: v === 'same' ? '' : (v as AppSettings['chat']['effort']) })
                }
              />
            </Field>
          </>
        )}
      </div>

      <h2 className="settings-h2">Study mode</h2>
      <p className="field-hint">
        研讀頁預設使用「Coding agents」選定的引擎（也可在每一頁的 Engine
        選單單獨切換）；翻譯與摘要使用「Speech → Services → 小模型」。
      </p>
      {!retired && (
        <div className="settings-grid">
          <Field
            label="Claude 研讀模型 · Study model"
            hint="只在引擎為 Claude Code 時使用；留空＝同 Claude Code 模型"
          >
            <ModelSelect
              value={settings.study.model}
              empty="同 Claude Code"
              onChange={(model) => set('study', { model })}
            />
          </Field>
          <Field label="Claude 研讀 effort · Study effort" hint="只在引擎為 Claude Code 時使用">
            <Segmented
              label="Study effort"
              value={settings.study.effort || 'same'}
              options={[
                { value: 'same', label: 'Same' },
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Med' },
                { value: 'high', label: 'High' }
              ]}
              onChange={(v) =>
                set('study', { effort: v === 'same' ? '' : (v as AppSettings['study']['effort']) })
              }
            />
          </Field>
        </div>
      )}
    </>
  )
}

function NotifyPage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <div className="toggle-row">
        <Toggle
          checked={settings.ui.notifications.permission}
          onChange={(permission) =>
            set('ui', { notifications: { ...settings.ui.notifications, permission } })
          }
          label="視窗在背景時，需要批准就通知"
        />
        <Toggle
          checked={settings.ui.notifications.done}
          onChange={(done) => set('ui', { notifications: { ...settings.ui.notifications, done } })}
          label="視窗在背景時，工作完成（超過 10 秒）就通知"
        />
      </div>
    </>
  )
}

function BudgetPage({ settings, set }: TabProps): React.JSX.Element {
  return (
    <>
      <p className="field-hint">
        5 小時與每週用量提醒適用於 Antigravity 與 Claude
        Code（配額量表）；美元上限與昂貴回合僅適用於 Claude Code（回報的 API 等價金額）。接近 80%
        時會提醒，超過時跳紅色提示；每個門檻每期只提醒一次。0 代表不限。
      </p>
      <div className="settings-grid">
        <Field label="每日上限（USD）">
          <input
            type="number"
            min={0}
            step={1}
            value={settings.budget.dailyUsd}
            onChange={(e) => set('budget', { dailyUsd: Math.max(0, +e.target.value || 0) })}
          />
        </Field>
        <Field label="每週上限（USD）">
          <input
            type="number"
            min={0}
            step={5}
            value={settings.budget.weeklyUsd}
            onChange={(e) => set('budget', { weeklyUsd: Math.max(0, +e.target.value || 0) })}
          />
        </Field>
        <Field label="5 小時用量提醒（%）">
          <input
            type="number"
            min={0}
            max={100}
            step={5}
            value={settings.budget.fiveHourPct}
            onChange={(e) =>
              set('budget', { fiveHourPct: Math.min(100, Math.max(0, +e.target.value || 0)) })
            }
          />
        </Field>
        <Field label="每週用量提醒（%）">
          <input
            type="number"
            min={0}
            max={100}
            step={5}
            value={settings.budget.weekPct}
            onChange={(e) =>
              set('budget', { weekPct: Math.min(100, Math.max(0, +e.target.value || 0)) })
            }
          />
        </Field>
        <Field label="昂貴回合（USD）" hint="單一回合超過這個金額時，對話紀錄的結果列標成橘色">
          <input
            type="number"
            min={0}
            step={0.5}
            value={settings.budget.expensiveTurnUsd}
            onChange={(e) => set('budget', { expensiveTurnUsd: Math.max(0, +e.target.value || 0) })}
          />
        </Field>
      </div>
    </>
  )
}

/* ---------- narrator ---------- */

function NarratorPage({ settings, set }: TabProps): React.JSX.Element {
  const n = settings.narrator
  const unit = settings.voice.speechLang === 'en' ? '個英文單字' : '字'
  const showClaudeModel = !settings.claude.retired && settings.llm.provider !== 'gemini'
  return (
    <>
      <Toggle
        checked={n.enabled}
        onChange={(enabled) => set('narrator', { enabled })}
        label="角色旁白"
      />
      <p className="field-hint">
        旁白、Objective 與記憶整理統一使用「Speech → Services → 小模型」設定的來源（Gemini
        Flash-Lite 或備援）。
      </p>
      <div className="settings-grid">
        {showClaudeModel && (
          <Field
            label="Claude 旁白模型"
            hint="只在小模型來源為 Claude 時使用；使用 Gemini 時由 Services → 小模型決定"
          >
            <ModelSelect value={n.model} onChange={(model) => set('narrator', { model })} />
          </Field>
        )}
        <Field label={`語音長度上限（${unit}）`}>
          <input
            type="number"
            min={4}
            max={120}
            value={n.maxSpeech}
            onChange={(e) => set('narrator', { maxSpeech: Number(e.target.value) })}
          />
        </Field>
        <Field label="字幕長度上限（字）">
          <input
            type="number"
            min={8}
            max={240}
            value={n.maxSubtitle}
            onChange={(e) => set('narrator', { maxSubtitle: Number(e.target.value) })}
          />
        </Field>
        <Field label="工具播報間隔（秒）" hint="兩次工具短句之間至少間隔">
          <input
            type="number"
            min={0}
            max={600}
            value={n.toolLineGapSec}
            onChange={(e) => set('narrator', { toolLineGapSec: Number(e.target.value) })}
          />
        </Field>
        <Field label="閒置多久後主動說話（分鐘）" hint="之後間隔加倍；只在視窗在前景時">
          <input
            type="number"
            min={1}
            max={120}
            value={n.idleMinutes}
            onChange={(e) => set('narrator', { idleMinutes: Number(e.target.value) })}
          />
        </Field>
      </div>
      <div className="field">
        <span className="field-label">什麼時候說話</span>
        <div className="toggle-row">
          {(
            [
              ['ack', '收到指令'],
              ['tools', '工作較久時偶爾提到工具'],
              ['permission', '請求權限'],
              ['summary', '每輪結束摘要'],
              ['welcome', '開啟時歡迎'],
              ['idle', '閒置時主動說話']
            ] as const
          ).map(([k, label]) => (
            <Toggle
              key={k}
              checked={n.speakOn[k]}
              label={label}
              onChange={(v) => set('narrator', { speakOn: { ...n.speakOn, [k]: v } })}
            />
          ))}
        </div>
      </div>
    </>
  )
}

function PromptPage({ settings, set }: TabProps): React.JSX.Element {
  const n = settings.narrator
  return (
    <>
      <Field label="旁白 prompt 模板" wide>
        <textarea
          className="mono"
          rows={16}
          value={n.promptTemplate}
          onChange={(e) => set('narrator', { promptTemplate: e.target.value })}
        />
      </Field>
      <div className="placeholders">
        {PLACEHOLDERS.map(([k, v]) => (
          <span key={k}>
            <code>{k}</code> {v}
          </span>
        ))}
      </div>
      <button
        className="btn"
        onClick={async () =>
          set('narrator', { promptTemplate: await window.api.defaultPromptTemplate() })
        }
      >
        還原預設模板
      </button>
    </>
  )
}
