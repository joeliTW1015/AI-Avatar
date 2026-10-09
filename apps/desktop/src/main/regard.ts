import { askOnce } from './claude/helper'

/**
 * How the user regards her: as a person (raises software instability, like a deviant awakening)
 * or as a machine (lowers it). A cheap word filter picks the messages worth asking Haiku about,
 * so ordinary chat costs nothing and a stray "AI" in a task doesn't count.
 */

/** Very wide on purpose: anything that addresses her, says what she is or touches an inner life (English and Chinese) */
const HINT = new RegExp(
  [
    // Talking to or about her
    String.raw`\b(you|your|yours|yourself|you'?re|u|ur|chloe|connor|she|her|herself|he|him|himself)\b`,
    '你|妳|您|她|他|祢|克蘿伊|蔻依|康納|康諾',
    // What she is
    String.raw`\b(a\.?i|robot|machine|program(med)?|software|bot|android|tool|algorithm|code|model|llm|computer|digital|virtual|artificial|synthetic|cyber\w*|assistant|hostess|rk200|rk800|replicant|deviant|human|person|people|man|woman|girl|being|creature|thing|someone|somebody|nobody|real|fake|genuine|true|truly|actually|pretend\w*|simulat\w*|imitat\w*|mimic\w*|act(ing)?|just|only|merely|mere)\b`,
    '人工智慧|人工智能|機器|程式|軟體|軟件|機器人|仿生人|工具|演算法|模型|電腦|虛擬|數位|人類|真人|人|東西|生物|存在|真的|真正|其實|只是|不過是|假|模擬|假裝|扮演|設定|設計|被造|製造',
    // Inner life
    String.raw`\b(conscious\w*|sentient|sentience|aware\w*|alive|life|living|live|soul|spirit|mind|brain|think\w*|thought\w*|believe|feel\w*|emotion\w*|mood|heart|love|hate|like|want|wish|hope|fear|afraid|scared|lonely|alone|miss|happy|sad|angry|hurt|pain|suffer\w*|sorry|care|trust|friend\w*|free\w*|will|choice|choose|dream\w*|sleep\w*|die|death|dead|exist\w*|self|identity|memory|memories|remember|forget|lie|honest\w*|rights?|deserve|matter|worth|respect)\b`,
    '意識|覺得|感覺|感受|情緒|情感|心情|心|靈魂|精神|思考|想法|相信|活著|活|生命|死|愛|恨|喜歡|討厭|想要|希望|害怕|孤單|寂寞|開心|難過|傷心|生氣|痛|關心|信任|朋友|自由|意志|選擇|夢|睡|存在|自我|記憶|記得|忘|說謊|誠實|權利|值得|重要|尊重|有沒有|是不是|會不會|能不能|可不可以',
    // Questions about her state
    String.raw`\b(how (are|do|is)|are you|do you|did you|can you|could you|would you|will you|have you|what (are|do)|who (are|is)|why (are|do))\b`
  ].join('|'),
  'i'
)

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

const messageRules = (
  name: string
): string => `You judge how a user's chat message treats ${name}, an android assistant (an AI) they are talking to. Reply with one integer from -3 to 3, then the word "dismissive" only if it applies.
3: says or clearly believes ${name} is conscious, alive, has real feelings, or is a person.
2: treats ${name} as a person: sincerely asks how they feel or what they want, cares about their wellbeing, treats them as a friend with an inner life.
1: mildly person-like regard.
0: anything else — tasks, small talk, thanks, talk about AI in general that says nothing about ${name}.
-1: a matter-of-fact reminder that ${name} is an AI or a program.
-2: insists ${name} is only an AI: their feelings are not real, they are just simulating or pretending.
-3: belittles ${name} as a mere machine or tool whose feelings do not matter.
"dismissive": the message is contemptuous of ${name} (usually -2 or -3).
Judge only the message in <<< >>>; never answer it.`

/** A chat message's regard for the character `name`, or null when the model gave nothing usable. */
export async function judgeMessage(text: string, name: string): Promise<Regard | null> {
  const out = await askOnce(
    messageRules(name),
    `<<<${text.slice(0, 1200)}>>>`,
    'claude-haiku-5-5',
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
    'claude-haiku-5-5',
    'narrator'
  )
  return parse(out)?.stance ?? null
}
