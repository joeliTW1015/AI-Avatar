/**
 * Context the app puts in front of a user message, invisible to the user: "[Reading: …]" (the
 * study page and position) and "[Now: …]" (the music and background, for chat) and "[Memory: …]" (memories that fit the message, for chat) and "[Learning: …]" (English Learning Mode's correction rules, for chat). Stripped
 * wherever the message is shown, remembered or judged.
 */
export const APP_PREFIX = /^(?:\[(?:Reading|Now|Memory|Learning): [^\]\n]*\]\n)+/

export const stripAppPrefix = (text: string): string => text.replace(APP_PREFIX, '')
