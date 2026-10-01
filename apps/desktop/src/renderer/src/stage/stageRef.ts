import type { Viewer } from './viewer'

/** The viewer of the stage on screen (talk mode reads her speech output and stops it). */
export const stageRef: { viewer: Viewer | null } = { viewer: null }
