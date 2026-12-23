// supabase/functions/fichaje-biometrico/index.ts
// Recibe el evento que manda el reloj Hikvision (HTTP Listening) cada vez que
// alguien marca por huella o rostro, y llama a fichar_biometrico() en la base.
//
// SOLO para Laboratorio San Martín. No se toca ningún otro reloj en producción:
// esta función y la tabla/función SQL que usa (fichar_biometrico, de
// fase_biometrico_reloj.sql) son exclusivas de esta empresa.
//
// Secrets necesarios (Supabase → Edge Functions → Secrets):
//   BIOMETRICO_USER, BIOMETRICO_PASS  (si el reloj autentica por Basic Auth)
//   BIOMETRICO_SECRET                 (alternativa: header x-webhook-secret o ?secret=)
// Se requiere AL MENOS UNO de los dos mecanismos configurado; si no hay
// ninguno, la función falla cerrada (no procesa nada).
// (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY ya vienen inyectadas por Supabase.)

import { createClient } from 'npm:@supabase/supabase-js@2'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

function autorizado(req: Request): boolean {
  const user = Deno.env.get('BIOMETRICO_USER')
  const pass = Deno.env.get('BIOMETRICO_PASS')
  const secret = Deno.env.get('BIOMETRICO_SECRET')
  if (!user && !pass && !secret) return false // falla cerrada: nada configurado

  const auth = req.headers.get('authorization') || ''
  if (user && pass && auth.startsWith('Basic ')) {
    try {
      const [u, p] = atob(auth.slice(6)).split(':')
      if (u === user && p === pass) return true
    } catch (_) { /* header mal formado */ }
  }
  if (secret) {
    if (req.headers.get('x-webhook-secret') === secret) return true
    const url = new URL(req.url)
    if (url.searchParams.get('secret') === secret) return true
  }
  return false
}

// Extrae { dni, fechaHora } del evento del reloj. El formato exacto depende de
// cómo esté configurado el HTTP Listening en el dispositivo (JSON o
// multipart/form-data con una parte "event_log" en JSON) — se soportan ambos.
async function leerEvento(req: Request): Promise<{ dni: string | null, ts: string | null, crudo: unknown }> {
  const ct = req.headers.get('content-type') || ''
  let body: any = null

  if (ct.includes('multipart/form-data')) {
    const form = await req.formData()
    const parte = form.get('event_log') ?? form.get('anpr') ?? form.get('Picture') ?? null
    if (typeof parte === 'string') {
      try { body = JSON.parse(parte) } catch (_) { body = null }
    }
  } else {
    const texto = await req.text()
    try { body = JSON.parse(texto) } catch (_) { body = null }
  }

  const ace = body?.AccessControllerEvent ?? body?.ANPR ?? {}
  const dni: string | null = ace.employeeNoString ?? ace.employeeNo ?? body?.employeeNoString ?? null
  const ts: string | null = body?.dateTime ?? null
  return { dni, ts, crudo: body }
}

Deno.serve(async (req) => {
  if (!autorizado(req)) {
    return new Response('no autorizado', { status: 401 })
  }

  const { dni, ts, crudo } = await leerEvento(req)
  if (!dni) {
    console.error('fichaje-biometrico: evento sin employeeNoString', JSON.stringify(crudo))
    return new Response('sin dni', { status: 200 }) // 200 para que el reloj no reintente en loop
  }

  const { data, error } = await supabase.rpc('fichar_biometrico', {
    p_dni: dni,
    p_tipo: null,
    p_ts: ts ?? new Date().toISOString(),
  })

  if (error) {
    console.error('fichaje-biometrico: error RPC', error)
    return new Response('error interno', { status: 500 })
  }
  if (!data?.ok) {
    console.warn('fichaje-biometrico: rechazado', data)
  }
  return new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
})
