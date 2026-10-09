import type { MusicAction } from '../../../shared/types'

/**
 * Short spoken music commands handled on the spot, without a round trip through Claude:
 * "暫停音樂", "下一首", "replay the song", … Anything longer or less clear ("放點輕鬆的音樂")
 * goes to the page as usual and she uses her music tools.
 */
const RULES: [MusicAction, RegExp][] = [
  [
    'next',
    /^(下一首|下一曲|換一首|換首歌|切歌|跳過這首|(play )?(the )?next (song|track)|skip (this )?(song|track)|next)$/
  ],
  [
    'previous',
    /^(上一首|上一曲|前一首|(play )?(the )?previous (song|track)|(go )?back a (song|track)|previous)$/
  ],
  [
    'replay',
    /^(重播|重新播放|從頭播放?|再播一次|replay( (the|this) (song|track))?|restart (the|this) (song|track)|play (it|that) again)$/
  ],
  ['pause', /^(暫停|暫停音樂|暫停播放|音樂暫停|先暫停|pause( (the )?music)?)$/],
  [
    'resume',
    /^(繼續播放?|繼續放音樂|繼續音樂|恢復播放|resume( (the )?music)?|unpause( (the )?music)?|continue (the )?music)$/
  ],
  [
    'stop',
    /^(停止音樂|停止播放|關掉音樂|音樂關掉|關音樂|不要放了|stop (the )?music|turn off (the )?music)$/
  ]
]

/** Simplified forms the recogniser may write for these few words */
const TRAD: Record<string, string> = {
  暂: '暫',
  继: '繼',
  续: '續',
  关: '關',
  乐: '樂',
  换: '換',
  过: '過',
  这: '這',
  从: '從',
  头: '頭',
  复: '復',
  听: '聽',
  么: '麼',
  吗: '嗎'
}

export const TRAD_MAP = TRAD

const clean = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/[\u4e00-\u9fff]/g, (c) => TRAD[c] ?? c)
    .toLowerCase()
    .replace(/^(chloe|connor|克蘿伊|克洛伊|康納|康諾)[,，\s]*/, '')
    .replace(/(please|謝謝|一下|吧|啦|喔|哦|呢|好嗎)/g, '')
    .replace(/[\s,，。.!！?？、~～]+/g, ' ')
    .trim()

/** The music command a short utterance is, if it is one */
export function musicIntent(text: string): MusicAction | null {
  const t = clean(text)
  if (!t || t.length > 32) return null
  for (const [action, re] of RULES) if (re.test(t) || re.test(t.replace(/ /g, ''))) return action
  return null
}
