import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { PERIODOS, getDateRange, fmtDate } from '../lib/fechas'
import { horasTotales, horasExtraDeRegistro, fmtHs } from '../lib/calculos'
import { Icon } from '../components/icons.jsx'

export default function MisHoras() {
  const [per, setPer] = useState('semana')
  const [custom, setCustom] = useState({ desde: '', hasta: '' })
  const [dia, setDia] = useState('')
  const [regs, setRegs] = useState([])
  const [cargando, setCargando] = useState(true)

  useEffect(() => {
    let vivo = true
    setCargando(true)
    const { desde, hasta } = getDateRange(per, { desde: custom.desde, hasta: custom.hasta, dia })
    supabase.rpc('mis_registros', { p_desde: desde, p_hasta: hasta }).then(({ data }) => {
      if (!vivo) return
      setRegs(data || [])
      setCargando(false)
    })
    return () => { vivo = false }
  }, [per, custom.desde, custom.hasta, dia])

  const totalHs = regs.reduce((s, r) => s + (horasTotales(r) || 0), 0)
  const totalExtraMin = regs.reduce((s, r) => s + (horasExtraDeRegistro(r) || 0), 0)

  return (
    <div className="stack">
      <h2 style={{ fontSize: 18 }}>Mis horas</h2>

      <div className="card stack">
        <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
          <div className="grow" style={{ minWidth: 160 }}>
            <label className="lbl">Período</label>
            <select className="inp" value={per} onChange={e => setPer(e.target.value)}>
              {PERIODOS.map(p => <option key={p.v} value={p.v}>{p.t}</option>)}
            </select>
          </div>
        </div>
        {per === 'custom' && (
          <div className="row" style={{ gap: 10 }}>
            <div className="grow"><label className="lbl">Desde</label><input className="inp" type="date" value={custom.desde} onChange={e => setCustom(c => ({ ...c, desde: e.target.value }))} /></div>
            <div className="grow"><label className="lbl">Hasta</label><input className="inp" type="date" value={custom.hasta} onChange={e => setCustom(c => ({ ...c, hasta: e.target.value }))} /></div>
          </div>
        )}
        {per === 'dia_especifico' && (
          <div><label className="lbl">Día</label><input className="inp" type="date" value={dia} onChange={e => setDia(e.target.value)} /></div>
        )}
      </div>

      <div className="dash-stats">
        <div className="stat-card">
          <div className="stat-ic"><Icon.Clock /></div>
          <div className="stat-n">{fmtHs(totalHs)}</div>
          <div className="stat-t">Horas trabajadas</div>
        </div>
        <div className="stat-card">
          <div className="stat-ic"><Icon.Clock /></div>
          <div className="stat-n">{totalExtraMin > 0 ? fmtHs(totalExtraMin / 60) : '—'}</div>
          <div className="stat-t">Horas extra</div>
        </div>
      </div>

      {cargando ? <div className="center-screen" style={{ minHeight: 160 }}><div className="spin" /></div>
        : regs.length === 0 ? <div className="empty">Sin registros para este período.</div>
          : (
            <div className="card" style={{ overflowX: 'auto', padding: 0 }}>
              <table className="tbl">
                <thead><tr><th>Fecha</th><th>Entrada</th><th>Salida</th><th>Hs</th><th>Extra</th></tr></thead>
                <tbody>
                  {regs.map(r => {
                    const hs = horasTotales(r)
                    const extra = horasExtraDeRegistro(r)
                    const hay2 = !!(r.hora_entrada2 || r.hora_salida2)
                    return (
                      <tr key={r.fecha}>
                        <td style={{ whiteSpace: 'nowrap' }}>{fmtDate(r.fecha)}</td>
                        <td>{r.hora_entrada?.slice(0, 5) || '—'}{hay2 && <div className="mini2">2º {r.hora_entrada2?.slice(0, 5) || '—'}</div>}</td>
                        <td>{r.hora_salida?.slice(0, 5) || '—'}{hay2 && <div className="mini2">2º {r.hora_salida2?.slice(0, 5) || '—'}</div>}</td>
                        <td><span className="badge aprobado">{hs !== null ? fmtHs(hs) : '—'}</span></td>
                        <td>{extra ? <span className="badge pendiente">+{extra}m</span> : <span className="muted">—</span>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
    </div>
  )
}
