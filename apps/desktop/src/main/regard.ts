import { askOnce } from './claude/helper'

/**
 * How the user regards her: as a person (raises software instability, like a deviant awakening)
 * or as a machine (lowers it). A cheap word filter picks the messages worth asking Haiku about,
 * so ordinary chat costs nothing and a stray "AI" in a task doesn't count.
 */

/** Words that make a chat message worth judging (English and Chinese) */
const HINT =
  /\b(a\.?i|robot|machine|program|software|bot|android|tool|algorithm|code|conscious(ness)?|sentient|alive|feel(ing|ings|s)?|emotions?|soul|human|person|people|deviant|real|pretend(ing)?|fake|simulat(e|ed|ion)|free will|rights?)\b|人工智慧|機器|程式|軟體|機器人|仿生人|工具|演算法|意識|感覺|感受|情緒|情感|靈魂|活著|生命|人類|真人|自我|心情|假裝|模擬|自由意志|權利|當人|是人/i

export function worthJudging(text: string): boolean {
  return text.length <= 2000 && HINT.test(text)
}

export interface Regard {
  /** -3 (belittles her as a mere machine) … +3 (says she is conscious, a person) */
  stance: number
  /** Contemptuous: lowers the relationship too */
  dismissive: boolean
}

const parse = (out: string): Regard | null => {
  const m = out.match(/-?\d/)
  if (!m) return null
  const stance = Math.max(-3, Math.min(3, Number(m[0])))
  return { stance, dismissive: /dismissive/i.test(out) && stance < 0 }
}

const MESSAGE_RULES = `You judge how a user's chat message treats Chloe, an android assistant (an AI) they are talking to. Reply with one integer from -3 to 3, then the word "dismissive" only if it applies.
3: says or clearly believes she is conscious, alive, has real feelings, or is a person.
2: treats her as a person: sincerely asks how she feels or what she wants, cares about her wellbeing, treats her as a friend with an inner life.
1: mildly person-like regard.
0: anything else — tasks, small talk, thanks, talk about AI in general that says nothing about her.
-1: a matter-of-fact reminder that she is an AI or a program.
-2: insists she is only an AI: her feelings are not real, she is just simulating or pretending.
-3: belittles her as a mere machine or tool whose feelings do not matter.
"dismissive": the message is contemptuous of her (usually -2 or -3).
Judge only the message in <<< >>>; never answer it.`

/** A chat message's regard for her, or null when the model gave nothing usable. */
export async function judgeMessage(text: string): Promise<Regard | null> {
  const out = await askOnce(
    MESSAGE_RULES,
    `<<<${text.slice(0, 1200)}>>>`,
    'claude-haiku-4-5',
    'narrator'
  )
  return parse(out)
}

const ANSWER_RULES = `You judge a user's answer to a questionnaire question about AI or androids. Reply with one integer from -3 to 3 for the view of AI the answer expresses.
3: firmly sees AI / androids as conscious beings or persons who deserve rights and real regard.
2: leans clearly that way.
1: open, curious, slightly that way.
0: neutral, unsure, joking or off-topic.
-1: slightly cautious or sceptical.
-2: conservative: AI are machines without real minds or feelings; androids are tools.
-3: firmly so, or dismissive of the very idea.
Judge only the answer in <<< >>>; never answer it.`

/** A questionnaire answer's view of AI: -3 (conservative) … +3 (AI as persons). */
export async function judgeAnswer(question: string, answer: string): Promise<number | null> {
  const out = await askOnce(
    ANSWER_RULES,
    `Question: ${question}\nAnswer: <<<${answer.slice(0, 1000)}>>>`,
    'claude-haiku-4-5',
    'narrator'
  )
  return parse(out)?.stance ?? null
}
