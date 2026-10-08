import { useEffect } from 'react'
import { useStore } from '../store/store'
import { configureController, initController } from './controller'

/** Read the game controller in this window (App and PetApp), following Settings → Controller. */
export function useGamepad(): void {
  const cfg = useStore((s) => s.settings?.ui.gamepad)
  useEffect(() => {
    initController()
  }, [])
  useEffect(() => {
    configureController(cfg)
  }, [cfg])
}
