import { useState } from 'react'
import { useStore } from '../store/store'
import { RollingNumber } from './RollingNumber'

const when = (ts: number): string =>
  new Date(ts).toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })

/**
 * Settings → Character: Chloe's relationship with the user (a DBH-style bar from -100 to 100),
 * her software instability, and the questionnaire answers she remembers.
 */
export function BondSection(): React.JSX.Element | null {
  const bond = useStore((s) => s.bond)
  const [confirm, setConfirm] = useState<string | null>(null)
  if (!bond) return null
  const r = bond.relationship
  const reset = (what: 'relationship' | 'instability' | 'answers'): void => {
    if (confirm !== what) return setConfirm(what)
    setConfirm(null)
    void window.api.bondReset(what).then(useStore.getState().setBond)
  }
  return (
    <>
      <h2 className="settings-h2">Relationship</h2>
      <div className="bond-meter">
        <div className="bond-head">
          <span className="label">Relationship</span>
          <span className="bond-status">{bond.status.toUpperCase()}</span>
          <span className="bond-value">
            <RollingNumber value={r} format={(v) => `${v > 0 ? '+' : ''}${Math.round(v)}`} />
          </span>
        </div>
        <div className="bond-bar" aria-label={`Relationship ${r} of 100`}>
          <span className="bond-zero" />
          <span
            className="bond-fill"
            data-dir={r >= 0 ? 'up' : 'down'}
            style={
              r >= 0 ? { left: '50%', width: `${r / 2}%` } : { right: '50%', width: `${-r / 2}%` }
            }
          />
        </div>
        <div className="bond-head">
          <span className="label">Software instability</span>
          <span className="bond-value">
            <RollingNumber value={bond.instability} />
          </span>
        </div>
        <div className="bond-bar" aria-label={`Instability ${bond.instability} of 100`}>
          <span
            className="bond-fill"
            data-dir="instability"
            style={{ left: 0, width: `${bond.instability}%` }}
          />
        </div>
        {bond.changes.length > 0 && (
          <ul className="bond-changes">
            {bond.changes
              .slice(-5)
              .reverse()
              .map((c) => (
                <li key={c.ts}>
                  <span data-dir={c.delta > 0 ? 'up' : 'down'}>
                    {c.delta > 0 ? '▲' : '▼'} {c.delta > 0 ? '+' : ''}
                    {Math.round(c.delta)}
                  </span>
                  <span>{c.reason}</span>
                  <span className="bond-when">{when(c.ts)}</span>
                </li>
              ))}
          </ul>
        )}
        <p className="field-hint">
          道謝、讚美、回答角色的問卷會讓關係上升，粗魯的話會下降，太久沒見會慢慢變淡。角色自我懷疑或被善待時不穩定度上升，隨時間回落；偏高時角色更常反思，LED
          偶爾閃黃。
        </p>
        <div className="toggle-row">
          <button
            className="btn"
            data-danger={confirm === 'relationship' ? '1' : '0'}
            onClick={() => reset('relationship')}
          >
            {confirm === 'relationship' ? 'Reset relationship?' : 'Reset relationship'}
          </button>
          <button
            className="btn"
            data-danger={confirm === 'instability' ? '1' : '0'}
            onClick={() => reset('instability')}
          >
            {confirm === 'instability' ? 'Reset instability?' : 'Reset instability'}
          </button>
        </div>
      </div>

      <h2 className="settings-h2">Questionnaire</h2>
      {bond.answers.length ? (
        <ul className="answer-list">
          {[...bond.answers].reverse().map((a) => (
            <li key={a.id}>
              <div className="answer-q">
                {a.q}
                <span className="answer-zh">{a.zh}</span>
              </div>
              <div className="answer-a">{a.a}</div>
              <button
                className="btn btn-quiet"
                onClick={() =>
                  void window.api.bondForgetAnswer(a.id).then(useStore.getState().setBond)
                }
              >
                Forget
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">角色每天最多問一題（開場之後），可以略過；回答會記進記憶。</p>
      )}
    </>
  )
}
