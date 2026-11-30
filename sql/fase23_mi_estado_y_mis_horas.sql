-- ============================================================================
-- FASE 23: Selector de entrada/salida al fichar + "Mis horas" para el empleado
-- Ejecutar en: Supabase → SQL Editor → pegar TODO → Run   (idempotente)
-- ----------------------------------------------------------------------------
-- NO TOCA fichar(): la función que valida y graba el fichaje (geocerca, cara,
-- cooldown) queda exactamente igual. Esto agrega 2 funciones de SOLO LECTURA,
-- para que el empleado pueda: (a) ver qué va a registrar ANTES de tocar
-- "Fichar" (y corregirlo si el sistema se equivoca, ej. turnos que cruzan la
-- medianoche), y (b) ver sus propias horas trabajadas/extra.
--
-- Por qué así y no "arreglando" la detección automática en fichar(): cambiar
-- la lógica central de fichar() es más riesgoso (toca geocerca/anti-doble) y
-- no cubre todos los casos. Dejar que la persona confirme o corrija el tipo es
-- más simple, más seguro, y fichar() YA acepta el tipo explícito (p_tipo) —
-- no hace falta cambiar nada ahí.
-- ============================================================================

-- ── 1) ¿Qué va a registrar la próxima vez que fichee? (para mostrar el botón
--    correcto y permitir corregirlo antes de confirmar) ─────────────────────
create or replace function public.mi_estado_fichaje()
returns jsonb language plpgsql security definer stable set search_path = public as $$
declare
  v_uid   uuid := auth.uid();
  v_p     public.personal;
  v_fecha date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_reg   public.registros;
  v_tipo  text;
begin
  if v_uid is null then return jsonb_build_object('ok', false); end if;
  select * into v_p from public.personal where user_id = v_uid and activo = true limit 1;
  if not found then return jsonb_build_object('ok', false); end if;

  select * into v_reg from public.registros where nombre = v_p.nombre and fecha = v_fecha limit 1;

  -- Misma secuencia que usa fichar() para auto-detectar (entrada→salida→entrada2→salida2)
  if v_reg.id is null or v_reg.hora_entrada is null then v_tipo := 'entrada';
  elsif v_reg.hora_salida is null then v_tipo := 'salida';
  elsif v_reg.hora_entrada2 is null then v_tipo := 'entrada';
  elsif v_reg.hora_salida2 is null then v_tipo := 'salida';
  else v_tipo := 'completo'; end if;

  return jsonb_build_object(
    'ok', true, 'tipo_sugerido', v_tipo,
    'hora_entrada', v_reg.hora_entrada, 'hora_salida', v_reg.hora_salida,
    'hora_entrada2', v_reg.hora_entrada2, 'hora_salida2', v_reg.hora_salida2
  );
end $$;
grant execute on function public.mi_estado_fichaje() to authenticated;


-- ── 2) Mis propios registros de un período (para "Mis horas") ───────────────
-- Devuelve SOLO las filas de la persona que llama (match por nombre, igual
-- que usa fichar() internamente). p_desde/p_hasta null = sin límite ese lado.
create or replace function public.mis_registros(p_desde date default null, p_hasta date default null)
returns jsonb language plpgsql security definer stable set search_path = public as $$
declare v_p public.personal;
begin
  select * into v_p from public.personal where user_id = auth.uid() and activo = true limit 1;
  if not found then return '[]'::jsonb; end if;

  return coalesce((
    select jsonb_agg(row_to_json(t) order by t.fecha desc) from (
      select fecha, turno, hora_entrada, hora_salida, hora_entrada2, hora_salida2, observaciones
      from public.registros
      where nombre = v_p.nombre
        and (p_desde is null or fecha >= p_desde)
        and (p_hasta is null or fecha <= p_hasta)
    ) t
  ), '[]'::jsonb);
end $$;
grant execute on function public.mis_registros(date, date) to authenticated;

-- ============================================================================
-- Verificación (logueado como un empleado, en el SQL Editor hay que probar
-- como admin igual que las demás — esta función usa auth.uid() del que llama):
--   select public.mi_estado_fichaje();
--   select public.mis_registros(current_date - 7, current_date);
-- ============================================================================
