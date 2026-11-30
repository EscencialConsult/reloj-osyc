import { useEffect, useRef, useState, useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession } from '../lib/session.jsx'
import { cargarFacial } from '../lib/facial'
import { bestPosition } from '../lib/geo'
import ConsentModal, { CONSENT_VER } from '../components/ConsentModal.jsx'
import { Icon } from '../components/icons.jsx'

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
export default function Fichar() {
  const { nombre } = useSession()
  const [sp] = useSearchParams()
  const sedeParam = sp.get('sede') || null   // sucursal indicada por el QR (si vino por QR)
  const [now, setNow] = useState(new Date())
  const [estado, setEstado] = useState('')       // texto del botón mientras trabaja
  const [ocupado, setOcupado] = useState(false)
  const [result, setResult] = useState(null)     // { ok, msg }
  const [consent, setConsent] = useState(null)    // { resolve } cuando hay que pedirlo
  const faceState = useRef(null)                  // { enrolado }
  const [tipoSugerido, setTipoSugerido] = useState(null)  // 'entrada' | 'salida' | 'completo' | null (desconocido)
  const [tipoManual, setTipoManual] = useState(null)       // corrección manual, si la persona la pide

  const cargarEstado = useCallback(() => {
    supabase.rpc('mi_estado_fichaje').then(({ data }) => {
      setTipoSugerido(data?.ok ? data.tipo_sugerido : null)
    }).catch(() => setTipoSugerido(null))
  }, [])

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000)
    // precargar biometría + estado de enrolamiento (el vector NO se trae al cliente)
    cargarFacial().then(F => F.ready()).catch(() => {})
    supabase.rpc('mi_biometria').then(({ data }) => {
      faceState.current = { enrolado: !!(data && data.enrolado) }
    }).catch(() => { faceState.current = { enrolado: false } })
    cargarEstado()
    return () => clearInterval(t)
  }, [cargarEstado])

  // Lo que efectivamente se va a registrar: la corrección manual si la pidió,
  // si no lo que sugiere el sistema. Si no se pudo averiguar, null (fallback:
  // el servidor decide solo, como funcionaba antes).
  const tipoEfectivo = tipoManual || tipoSugerido
  const jornadaCompleta = tipoEfectivo === 'completo'

  const pedirConsentimiento = useCallback(() => {
    return new Promise(resolve => setConsent({ resolve }))
  }, [])

  function cerrarConsent(valor) {
    if (consent) consent.resolve(valor)
    setConsent(null)
  }

  // Puerta facial: 1ª vez registra; después verifica. Devuelve true si puede seguir.
  async function puertaFacial() {
    setEstado('Preparando cámara…')
    let F
    try { F = await cargarFacial(); await F.ready() }
    catch { setResult({ ok: false, msg: 'No pudimos cargar el reconocimiento facial. Revisá tu conexión.' }); return false }

    if (!faceState.current) {
      try {
        const { data } = await supabase.rpc('mi_biometria')
        faceState.current = { enrolado: !!(data && data.enrolado) }
      } catch { faceState.current = { enrolado: false } }
    }

    const esEnrol = !faceState.current.enrolado
    if (esEnrol) {
      const acepto = await pedirConsentimiento()
      if (!acepto) { setResult({ ok: false, msg: 'Para fichar con reconocimiento facial necesitás aceptar el uso del dato biométrico.' }); return false }
    }

    let cap
    try {
      cap = await F.capture(esEnrol
        ? { title: 'Registrá tu cara (1ª vez)', captureLabel: 'Registrar' }
        : { title: 'Verificá tu identidad', captureLabel: 'Verificar' })
    } catch (e) {
      if (e && e.code === 'cancel') return false
      setResult({ ok: false, msg: (e && e.msg) || 'No pudimos usar la cámara.' }); return false
    }

    if (esEnrol) {
      setEstado('Guardando tu registro…')
      const { data, error } = await supabase.rpc('guardar_biometria', { p_descriptor: cap.descriptor, p_consent_version: CONSENT_VER })
      if (error || !data?.ok) { setResult({ ok: false, msg: (data && data.msg) || 'No se pudo registrar tu cara.' }); return false }
      faceState.current = { enrolado: true }
      return true
    }

    // Verificación en el SERVIDOR (el vector guardado nunca se trae al celular)
    setEstado('Verificando tu identidad…')
    const { data: v, error: ve } = await supabase.rpc('verificar_rostro', { p_descriptor: cap.descriptor })
    if (ve || !v?.ok) {
      setResult({ ok: false, msg: 'No te reconocimos. Buscá buena luz, sacate lentes/barbijo y reintentá.' })
      return false
    }
    return true
  }

  async function fichar() {
    if (ocupado || jornadaCompleta) return
    setResult(null); setOcupado(true)
    try {
      if (!navigator.geolocation) { setResult({ ok: false, msg: 'Activá el GPS y probá de nuevo.' }); return }

      const caraOk = await puertaFacial()
      if (!caraOk) return

      setEstado('Afinando GPS…')
      let pos
      try { pos = await bestPosition({ timeout: 9000, desired: 18 }) }
      catch (err) {
        setResult({ ok: false, msg: err && err.code === 1
          ? 'Necesitás permitir la ubicación para fichar.'
          : 'No pudimos obtener tu ubicación. Salí a un lugar más abierto y reintentá.' })
        return
      }

      setEstado('Registrando…')
      const { latitude, longitude, accuracy } = pos.coords
      // Si sabemos qué va a registrar (sugerido o corregido a mano), se lo decimos
      // explícito al servidor. Si no se pudo averiguar, mandamos null y que decida
      // solo (igual que funcionaba antes de este cambio).
      const pTipo = (tipoEfectivo === 'entrada' || tipoEfectivo === 'salida') ? tipoEfectivo : null
      const { data, error } = await supabase.rpc('fichar', {
        p_sede_id: sedeParam, p_lat: latitude, p_lng: longitude, p_accuracy: accuracy, p_tipo: pTipo
      })
      if (error) { setResult({ ok: false, msg: 'Hubo un problema de conexión. Probá otra vez.' }); return }
      if (data?.ok) {
        const ent = data.tipo === 'entrada'
        setResult({ ok: true, msg: (ent ? '¡Ingreso registrado! ' : '¡Salida registrada! ') + [data.sede, data.hora].filter(Boolean).join(' · ') })
        setTipoManual(null)
        cargarEstado()
      } else {
        setResult({ ok: false, msg: data?.msg || 'No se pudo registrar el fichaje.' })
      }
    } finally {
      setOcupado(false); setEstado('')
    }
  }

  const labelBtn = jornadaCompleta ? 'Jornada completa'
    : tipoEfectivo === 'entrada' ? 'Fichar entrada'
      : tipoEfectivo === 'salida' ? 'Fichar salida'
        : 'Fichar'

  return (
    <div className="stack">
      <div className="card">
        <div className="clock-h">{String(now.getHours()).padStart(2, '0')}:{String(now.getMinutes()).padStart(2, '0')}</div>
        <div className="clock-d">{DIAS[now.getDay()]} {now.getDate()} de {MESES[now.getMonth()]}</div>
        <div style={{ height: 18 }} />
        <button className="fichar-btn" onClick={fichar} disabled={ocupado || jornadaCompleta}>
          {ocupado ? <><span className="spin" style={{ borderTopColor: '#fff', borderColor: 'rgba(255,255,255,.4)' }} /> {estado}</> : <><Icon.Pin width={26} height={26} /> {labelBtn}</>}
        </button>
        {!ocupado && (tipoEfectivo === 'entrada' || tipoEfectivo === 'salida') && (
          <button className="linklike" style={{ display: 'block', margin: '10px auto 0', fontSize: 13 }}
            onClick={() => setTipoManual(tipoEfectivo === 'entrada' ? 'salida' : 'entrada')}>
            ¿Es {tipoEfectivo === 'entrada' ? 'salida' : 'entrada'}? Tocá para corregir
          </button>
        )}
        {jornadaCompleta && <p className="muted" style={{ textAlign: 'center', marginTop: 10 }}>Ya registraste entrada y salida hoy.</p>}
        {result && <div className={'result ' + (result.ok ? 'ok' : 'err')}>{result.msg}</div>}
      </div>
      <p className="muted" style={{ textAlign: 'center' }}>Vas a fichar como <b style={{ color: 'var(--tinta)' }}>{nombre}</b></p>

      {consent && <ConsentModal onAceptar={() => cerrarConsent(true)} onRechazar={() => cerrarConsent(false)} />}
    </div>
  )
}
