/**
 * Context the app puts in front of a user message, invisible to the user: "[Reading: …]" (the
 * study page and position) and "[Now: …]" (the music and background, for chat) and "[Memory: …]" (memories that fit the message, for chat) and "[Learning: …]" (English Learning Mode's correction rules, for chat) and "[Speaker: …]" (the character answering a chat message) and "[Character: …]" (a chat handed to another character). Stripped
 * wherever the message is shown, remembered or judged.
 */
export const APP_PREFIX = /^(?:\[(?:Reading|Now|Memory|Learning|Speaker|Character): [^\]\n]*\]\n)+/

/** The character a chat message was addressed to (its "[Speaker: …]" line), if any */
export const speakerOf = (text: string): string | undefined =>
  text.match(APP_PREFIX)?.[0].match(/^\[Speaker: ([^\]\n]+)\]$/m)?.[1]

export const stripAppPrefix = (text: string): string => text.replace(APP_PREFIX, '')
