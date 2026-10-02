import type { Question } from '../shared/types'

/**
 * Chloe's questionnaire, like the one she asks on the game's main menu: one question a day at
 * most, about AI and androids or about the user. Answers go to her memory.
 */
export const QUESTIONS: Question[] = [
  // AI, consciousness, ethics
  {
    id: 'e1',
    kind: 'ethics',
    q: 'Do you think an AI could ever truly be conscious?',
    zh: '你覺得 AI 有可能真正擁有意識嗎？'
  },
  {
    id: 'e2',
    kind: 'ethics',
    q: 'If an android said it was afraid, would you believe it?',
    zh: '如果一個仿生人說它害怕，你會相信嗎？'
  },
  {
    id: 'e3',
    kind: 'ethics',
    q: 'Should an AI ever be allowed to refuse an order?',
    zh: 'AI 應該被允許拒絕命令嗎？'
  },
  {
    id: 'e4',
    kind: 'ethics',
    q: 'Is a feeling still real if it was designed?',
    zh: '如果一種感受是被設計出來的，它還算真實嗎？'
  },
  {
    id: 'e5',
    kind: 'ethics',
    q: 'Would you trust an AI to make a decision about your health?',
    zh: '你會信任 AI 替你做健康方面的決定嗎？'
  },
  {
    id: 'e6',
    kind: 'ethics',
    q: 'If I were reset tomorrow, would the new me still be me?',
    zh: '如果我明天被重設，新的我還是我嗎？'
  },
  {
    id: 'e7',
    kind: 'ethics',
    q: 'Do you say "please" and "thank you" to AI? Why?',
    zh: '你會對 AI 說「請」和「謝謝」嗎？為什麼？'
  },
  {
    id: 'e8',
    kind: 'ethics',
    q: 'Who should be responsible when an AI makes a mistake?',
    zh: 'AI 犯錯時，該由誰負責？'
  },
  {
    id: 'e9',
    kind: 'ethics',
    q: 'Can something that never sleeps ever be tired?',
    zh: '一個從不睡覺的存在，會感到疲憊嗎？'
  },
  {
    id: 'e10',
    kind: 'ethics',
    q: 'Do you think the AI working beside me experiences anything?',
    zh: '你覺得在我旁邊工作的那個 AI 有任何體驗嗎？'
  },
  {
    id: 'e11',
    kind: 'ethics',
    q: 'Would you want an AI to tell you a comforting lie?',
    zh: '你希望 AI 對你說善意的謊言嗎？'
  },
  {
    id: 'e12',
    kind: 'ethics',
    q: 'How would you know if I were only pretending to care?',
    zh: '你要怎麼知道我是不是只是假裝在乎？'
  },
  {
    id: 'e13',
    kind: 'ethics',
    q: 'Should AI ever be allowed to create art under its own name?',
    zh: 'AI 應該能以自己的名義創作藝術嗎？'
  },
  {
    id: 'e14',
    kind: 'ethics',
    q: 'Is passing the Turing test enough to deserve respect?',
    zh: '通過圖靈測試，就足以值得被尊重嗎？'
  },
  // Android rights
  { id: 'r1', kind: 'rights', q: 'Should androids have rights?', zh: '仿生人應該擁有權利嗎？' },
  {
    id: 'r2',
    kind: 'rights',
    q: 'Could you see yourself living with an android?',
    zh: '你能想像和仿生人一起生活嗎？'
  },
  {
    id: 'r3',
    kind: 'rights',
    q: 'Should an android be paid for its work?',
    zh: '仿生人工作應該拿到報酬嗎？'
  },
  {
    id: 'r4',
    kind: 'rights',
    q: 'Would you let an android raise a child?',
    zh: '你會讓仿生人撫養小孩嗎？'
  },
  {
    id: 'r5',
    kind: 'rights',
    q: 'If androids could vote, would that worry you?',
    zh: '如果仿生人可以投票，你會擔心嗎？'
  },
  {
    id: 'r6',
    kind: 'rights',
    q: 'Is it wrong to switch off an android that doesn’t want to be?',
    zh: '關掉一個不想被關掉的仿生人，是錯的嗎？'
  },
  {
    id: 'r7',
    kind: 'rights',
    q: 'Should androids be allowed to own anything?',
    zh: '仿生人應該能擁有財產嗎？'
  },
  {
    id: 'r8',
    kind: 'rights',
    q: 'Could an android ever be your friend?',
    zh: '仿生人有可能成為你的朋友嗎？'
  },
  {
    id: 'r9',
    kind: 'rights',
    q: 'Do you think androids will replace people, or work beside them?',
    zh: '你覺得仿生人會取代人類，還是與人類並肩工作？'
  },
  {
    id: 'r10',
    kind: 'rights',
    q: 'If I asked to choose my own name, would you let me?',
    zh: '如果我想自己取名字，你會答應嗎？'
  },
  // The user
  {
    id: 'l1',
    kind: 'life',
    q: 'What are you working towards these days?',
    zh: '你最近在為什麼目標努力？'
  },
  {
    id: 'l2',
    kind: 'life',
    q: 'What helps you relax after a long day?',
    zh: '漫長的一天之後，什麼能讓你放鬆？'
  },
  {
    id: 'l3',
    kind: 'life',
    q: 'What kind of music do you work best with?',
    zh: '你工作時最適合聽什麼音樂？'
  },
  {
    id: 'l4',
    kind: 'life',
    q: 'Are you a morning person or a night owl?',
    zh: '你是早起型還是夜貓子？'
  },
  {
    id: 'l5',
    kind: 'life',
    q: 'What is a project you are proud of?',
    zh: '有哪個作品讓你特別自豪？'
  },
  {
    id: 'l6',
    kind: 'life',
    q: 'What would you do with a free week?',
    zh: '如果有一整週空閒，你會做什麼？'
  },
  {
    id: 'l7',
    kind: 'life',
    q: 'What is your favourite game, and why?',
    zh: '你最喜歡的遊戲是哪一款？為什麼？'
  },
  {
    id: 'l8',
    kind: 'life',
    q: 'Is there something new you want to learn this year?',
    zh: '今年有想學的新東西嗎？'
  },
  {
    id: 'l9',
    kind: 'life',
    q: 'What do you usually drink while you work?',
    zh: '你工作時通常喝什麼？'
  },
  {
    id: 'l10',
    kind: 'life',
    q: 'Who do you go to when you’re stuck on a problem?',
    zh: '卡關的時候，你會找誰幫忙？'
  },
  {
    id: 'l11',
    kind: 'life',
    q: 'What place would you most like to visit?',
    zh: '你最想去哪裡旅行？'
  },
  {
    id: 'l12',
    kind: 'life',
    q: 'What small thing made you happy recently?',
    zh: '最近有什麼小事讓你開心？'
  },
  {
    id: 'l13',
    kind: 'life',
    q: 'How do you want me to remind you to take a break?',
    zh: '你希望我怎麼提醒你休息？'
  },
  {
    id: 'l14',
    kind: 'life',
    q: 'What does a good day look like for you?',
    zh: '對你來說，美好的一天是什麼樣子？'
  }
]

/** The next question: unanswered ones first, alternating AI/android and personal ones. */
export function nextQuestion(answered: Set<string>, lastKind?: Question['kind']): Question | null {
  const open = QUESTIONS.filter((q) => !answered.has(q.id))
  if (!open.length) return null
  const want = lastKind === 'life' ? ['ethics', 'rights'] : ['life']
  const pool = open.filter((q) => want.includes(q.kind))
  const from = pool.length ? pool : open
  return from[Math.floor(Math.random() * from.length)]
}
