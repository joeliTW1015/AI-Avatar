import { randomUUID } from 'node:crypto'
import type {
  AppSettings,
  AvatarEvent,
  AvatarMotion,
  ClaudeEvent,
  Emotion,
  SpokenLine
} from '../../shared/types'
import { pickLine, type Character } from '../character'
import type { GptSovitsTts } from '../tts/gptSovits'
import { Summarizer, wantsSubtitle } from './summarizer'

const MAX_EXCERPT = 2500

const FALLBACK = {
  ok: { speech: 'Done. The results are on screen.', subtitle: '完成了，結果在畫面上。' },
  fail: {
    speech: "That didn't go through. Please check the screen.",
    subtitle: '這次沒有順利完成，請看一下畫面。'
  }
}

interface TurnStats {
  request: string
  tools: Map<string, number>
  toolErrors: number
  lastText: string
}

/**
 * Decides when the avatar speaks and what it says. Cheap canned lines cover in-turn events;
 * the end of a turn gets a model-written summary line.
 */
export class Narrator {
  private summarizer: Summarizer
  private turn: TurnStats | null = null
  private lastSpokeAt = 0
  private sayingSeq = 0

  constructor(
    private ch: Character,
    private tts: GptSovitsTts,
    private settings: () => AppSettings,
    private emit: (ev: AvatarEvent) => void
  ) {
    this.summarizer = new Summarizer(ch, settings)
    if (settings().narrator.enabled) this.summarizer.prewarm()
  }

  dispose(): void {
    this.summarizer.close()
  }

  /** Prompt, model or language changed: the next summary starts a fresh helper session. */
  resetSummarizer(): void {
    this.summarizer.close()
    if (this.settings().narrator.enabled) this.summarizer.prewarm()
  }

  onInterrupt(): void {
    // The interrupt line already covers this turn; skip its end-of-turn summary.
    this.turn = null
    this.sayCanned('interrupt', 'neutral')
  }

  handle(ev: ClaudeEvent): void {
    const n = this.settings().narrator
    switch (ev.t) {
      case 'user':
        this.turn = { request: ev.text, tools: new Map(), toolErrors: 0, lastText: '' }
        if (n.speakOn.ack) this.sayCanned('ack', 'thinking')
        break

      case 'text':
        if (this.turn) this.turn.lastText = ev.text
        break

      case 'tool-use': {
        if (ev.parentId) break
        const t = this.turn
        if (t) t.tools.set(ev.name, (t.tools.get(ev.name) ?? 0) + 1)
        if (n.speakOn.tools && Date.now() - this.lastSpokeAt > n.toolLineGapSec * 1000)
          this.sayCanned(`tool:${ev.name}`, 'neutral')
        break
      }

      case 'tool-result':
        if (ev.isError && this.turn) this.turn.toolErrors++
        break

      case 'permission-request':
        if (n.speakOn.permission) this.sayCanned('permission', 'surprised')
        break

      case 'result':
        void this.summarizeTurn(ev)
        break

      case 'error':
        this.emit({ t: 'emotion', emotion: 'sad' })
        break
    }
  }

  /** Speak a line now (settings preview). */
  async preview(line: SpokenLine): Promise<boolean> {
    return this.say(line, 'happy', 'none', false, true)
  }

  private async summarizeTurn(ev: Extract<ClaudeEvent, { t: 'result' }>): Promise<void> {
    const t = this.turn
    this.turn = null
    const s = this.settings()
    if (!t || !s.narrator.enabled || !s.narrator.speakOn.summary) return
    const tools = [...t.tools].map(([name, n]) => `${name}×${n}`).join(', ') || '無'
    const finalText = (ev.text || t.lastText).slice(-MAX_EXCERPT)
    const event = [
      '【工作報告】Claude Code 剛結束一輪工作。你不是執行者，不需要做任何事；請以角色身分對使用者說一句話。',
      `使用者的要求：${t.request.slice(0, 500)}`,
      `工具使用：${tools}；工具錯誤 ${t.toolErrors} 次`,
      `結果：${ev.isError ? `失敗（${ev.subtype}）` : '完成'}，耗時 ${Math.round(ev.durationMs / 1000)} 秒`,
      `Claude 的最終回覆（節錄）：\n${finalText}`,
      '請只輸出一行 JSON。'
    ].join('\n')

    this.emit({ t: 'emotion', emotion: 'thinking' })
    const line = await this.summarizer.summarize(event)
    if (line) {
      await this.say(line, line.emotion, line.motion, false)
    } else {
      await this.say(
        ev.isError ? FALLBACK.fail : FALLBACK.ok,
        ev.isError ? 'sad' : 'happy',
        'none',
        false
      )
    }
  }

  private sayCanned(key: string, emotion: Emotion): void {
    if (!this.settings().narrator.enabled) return
    const line = pickLine(this.ch, key)
    if (line) void this.say(line, emotion, 'none', true)
  }

  private async say(
    line: SpokenLine,
    emotion: Emotion,
    motion: AvatarMotion,
    cacheable: boolean,
    force = false
  ): Promise<boolean> {
    if (!force && !this.settings().narrator.enabled) return false
    const seq = ++this.sayingSeq
    this.lastSpokeAt = Date.now()
    const audio = await this.tts.synthesize(line.speech, cacheable)
    // A newer line started while this one was synthesizing; drop the stale one.
    if (seq !== this.sayingSeq) return false
    const subtitle = wantsSubtitle(this.settings()) ? line.subtitle : undefined
    this.emit({ t: 'say', id: randomUUID(), speech: line.speech, subtitle, emotion, motion, audio })
    return audio !== null
  }
}
