import type { Viewer } from './viewer'
import type { Speaker } from './voiceStage'

/**
 * The stage on screen: `viewer` while the 3D stage is on (scene adjusting), `voice` always (talk
 * mode and the wake word read her speech output and stop it).
 */
export const stageRef: { viewer: Viewer | null; voice: Speaker | null } = {
  viewer: null,
  voice: null
}
