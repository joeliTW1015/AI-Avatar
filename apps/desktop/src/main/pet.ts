import { BrowserWindow } from 'electron'
import { PET_TITLE } from '../shared/app'

interface PetDeps {
  preload: string
  icon?: string
  /** Load the renderer into a window with the given location hash */
  load: (win: BrowserWindow, hash: string) => void
  size: () => { width: number; height: number }
  /** Called after the pet opens or closes */
  onChange: (open: boolean) => void
}

/**
 * Pet mode: a small frameless, transparent window with just the avatar, her subtitles and a
 * one-line input, kept above other windows where the window system allows it (Wayland does
 * not let apps do that; the user sets "Always on top" from the compositor's window menu).
 */
export class PetWindow {
  private win: BrowserWindow | null = null

  constructor(private deps: PetDeps) {}

  get open(): boolean {
    return this.win !== null
  }

  get window(): BrowserWindow | null {
    return this.win
  }

  show(): void {
    if (this.win) {
      this.win.show()
      this.win.focus()
      return
    }
    const { width, height } = this.deps.size()
    const win = new BrowserWindow({
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      // Fixed size: tiling compositors (COSMIC) float fixed-size windows instead of tiling them.
      // The size is picked in Settings instead.
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      // A distinct title so a compositor window rule can target the pet.
      title: PET_TITLE,
      ...(this.deps.icon ? { icon: this.deps.icon } : {}),
      webPreferences: { preload: this.deps.preload, sandbox: false }
    })
    this.win = win
    win.setAlwaysOnTop(true, 'floating')
    win.on('ready-to-show', () => win.show())
    win.on('closed', () => {
      this.win = null
      this.deps.onChange(false)
    })
    this.deps.load(win, 'pet')
    this.deps.onChange(true)
  }

  /** Apply a new size from Settings while open. */
  resize(): void {
    const { width, height } = this.deps.size()
    this.win?.setResizable(true)
    this.win?.setSize(width, height)
    this.win?.setResizable(false)
  }

  close(): void {
    this.win?.close()
  }
}
