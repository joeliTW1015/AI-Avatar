import type { SpeechTrack } from '../../../shared/types'
import { LipSync } from './lipSync'
import { setVoiceLevel } from './voiceLevel'
import { speechStreams } from './speechStreams'

/** What the stage needs to speak a line, with or without the 3D model */
export interface Speaker {
  /** Her voice level 0–1 each frame (drives the blue ring while the 3D stage is off) */
  onVoice: ((level: number) => void) | null
  speak(audio: ArrayBuffer | null, text: string, track?: SpeechTrack): Promise<void>
  speakStream(id: string, text: string): Promise<void>
  stopSpeaking(): void
  speechOutput(): { playing: boolean; rms: number }
  setVolume(v: number): void
  setMuted(muted: boolean): void
  setLipSync(mode: 'phonemes' | 'visemes' | 'volume'): void
  dispose(): void
}

/**
 * Her voice with the 3D stage off: audio and the voice level only. Nothing touches WebGL, so
 * the stage holds no GPU memory (the viewer and its context are disposed while it is off).
 */
export class VoiceStage implements Speaker {
  onVoice: ((level: number) => void) | null = null
  private lip = new LipSync()
  private fakeTalkUntil = 0
  private voice = 0
  private raf = 0
  private last = performance.now()

  constructor() {
    // Always the two-way-radio colour, as with the stage switched off before.
    this.lip.setRadio(true)
    this.loop()
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop)
    const now = performance.now()
    const dt = Math.min(0.1, (now - this.last) / 1000)
    this.last = now
    const target =
      now < this.fakeTalkUntil
        ? Math.max(0, Math.sin(now / 90) * 0.3 + Math.sin(now / 37) * 0.2 + 0.45)
        : this.lip.playing
          ? this.lip.volume()
          : 0
    this.voice += (target - this.voice) * Math.min(1, dt * 14)
    if (this.voice < 0.002) this.voice = 0
    this.onVoice?.(this.voice)
    setVoiceLevel(this.voice)
  }

  async speak(audio: ArrayBuffer | null, text: string, track?: SpeechTrack): Promise<void> {
    this.stopSpeaking()
    if (audio) {
      try {
        await this.lip.play(audio, track)
        return
      } catch (err) {
        console.warn('audio playback failed', err)
      }
    }
    const ms = Math.max(1200, [...text].length * 170)
    this.fakeTalkUntil = performance.now() + ms
    await new Promise((r) => setTimeout(r, ms))
  }

  async speakStream(id: string, text: string): Promise<void> {
    this.stopSpeaking()
    let played = 0
    try {
      played = await this.lip.playStream(speechStreams.read(id))
    } catch (err) {
      console.warn('stream playback failed', err)
    }
    if (played === 0) await this.speak(null, text)
  }

  stopSpeaking(): void {
    this.lip.stop()
    this.fakeTalkUntil = 0
  }

  speechOutput(): { playing: boolean; rms: number } {
    return { playing: this.lip.playing, rms: this.lip.outputRms() }
  }

  setVolume(v: number): void {
    this.lip.setVolume(v)
  }

  setMuted(muted: boolean): void {
    this.lip.setMuted(muted)
  }

  setLipSync(mode: 'phonemes' | 'visemes' | 'volume'): void {
    this.lip.usePhonemes = mode === 'phonemes'
  }

  dispose(): void {
    cancelAnimationFrame(this.raf)
    this.lip.stop()
    setVoiceLevel(0)
    void this.lip.audio.close().catch(() => undefined)
  }
}
