/** Her voice level right now (0…1), written by the viewer every frame (the controller's speech rumble reads it). */
let level = 0

export const setVoiceLevel = (v: number): void => {
  level = v
}

export const voiceLevel = (): number => level
