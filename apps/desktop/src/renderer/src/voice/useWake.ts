import { useEffect, useState } from 'react'
import { useStore } from '../store/store'
import { startWake, stopWake } from './wake'

/**
 * Keeps the wake-word listener running while it is switched on and nothing else needs the
 * microphone (talk mode, dictation, a one-shot approval). `here`: this window is the one
 * showing her (the full window while the pet is closed, the pet while it is open).
 */
export function useWake(here: boolean): void {
  const on = useStore((s) => !!s.settings?.dictation.enabled && !!s.settings.dictation.wake)
  const free = useStore((s) => s.talk === 'off' && s.listening === 'off')
  const rev = useStore((s) => s.characterRev)
  const [wake, setWake] = useState<{ words: string[]; lang: string } | null>(null)

  useEffect(() => {
    let live = true
    void window.api.getCharacter().then((c) => live && setWake(c.wake))
    return () => {
      live = false
    }
  }, [rev])

  const run = here && on && free && !!wake
  useEffect(() => {
    if (!run || !wake) return
    void startWake(wake.words, wake.lang)
    return stopWake
  }, [run, wake])
}
