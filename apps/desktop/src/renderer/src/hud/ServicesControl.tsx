import { useEffect, useState } from 'react'
import type { ServiceName, ServiceState } from '../../../shared/types'
import { useStore } from '../store/store'

const NAMES: Record<ServiceName, string> = { tts: 'TTS · GPT-SoVITS', stt: 'STT · faster-whisper' }
const STATUS: Record<ServiceState['status'], string> = {
  stopped: 'Stopped',
  starting: 'Starting',
  ready: 'Online',
  error: 'Error',
  external: 'Online · external',
  unmanaged: 'Unmanaged'
}

/** Start/stop/restart the local voice services and read their recent output. */
export function ServicesControl(): React.JSX.Element {
  const services = useStore((s) => s.services)
  return (
    <div className="services">
      {services.map((sv) => (
        <ServiceRow key={sv.name} sv={sv} />
      ))}
    </div>
  )
}

function ServiceRow({ sv }: { sv: ServiceState }): React.JSX.Element {
  const [log, setLog] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const showLog = log !== null

  useEffect(() => {
    if (!showLog) return
    const load = (): void => void window.api.serviceLogs(sv.name).then((t) => setLog(t))
    const timer = setInterval(load, 2000)
    return () => clearInterval(timer)
  }, [showLog, sv.name])

  const act = async (action: 'start' | 'stop' | 'restart'): Promise<void> => {
    setPending(true)
    try {
      await window.api.serviceControl(sv.name, action)
    } finally {
      setPending(false)
    }
  }
  const running = sv.status === 'ready' || sv.status === 'starting'
  const canStart = !running && sv.status !== 'external' && sv.status !== 'unmanaged'

  return (
    <div className="service" data-status={sv.status}>
      <div className="service-head">
        <span className="service-led" />
        <span className="service-name">{NAMES[sv.name]}</span>
        <span className="label service-status">{STATUS[sv.status]}</span>
        <span className="service-actions">
          {canStart && (
            <button className="btn" disabled={pending} onClick={() => void act('start')}>
              Start
            </button>
          )}
          {sv.owned && running && (
            <>
              <button className="btn" disabled={pending} onClick={() => void act('restart')}>
                Restart
              </button>
              <button className="btn" data-danger="1" onClick={() => void act('stop')}>
                Stop
              </button>
            </>
          )}
          <button
            className="btn-quiet"
            onClick={() =>
              showLog ? setLog(null) : void window.api.serviceLogs(sv.name).then(setLog)
            }
          >
            {showLog ? '隱藏紀錄' : '紀錄'}
          </button>
        </span>
      </div>
      {sv.detail && <div className="field-hint">{sv.detail}</div>}
      {showLog && (
        <pre className="service-log">{log.split('\n').slice(-30).join('\n') || '（沒有輸出）'}</pre>
      )}
    </div>
  )
}
