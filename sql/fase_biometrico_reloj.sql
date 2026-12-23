-- ============================================================================
-- Laboratorio San Martín — FASE BIOMÉTRICO: fichaje vía reloj Hikvision
-- Ejecutar en: Supabase → SQL Editor → Run   (es create or replace / alter,
-- se puede re-correr sin problema)
-- ----------------------------------------------------------------------------
-- SOLO PARA ESTA EMPRESA. Este archivo NO forma parte del instalador único
-- (setup_completo_ordenado.sql) y NO debe copiarse a otras bases de datos:
-- las demás empresas siguen fichando por GPS desde el celular, sin cambios.
--
-- fichar_biometrico(): hermana de fichar() (fase2_fichar.sql) pero:
--   · identifica a la persona por DNI (no por auth.uid(), porque el evento no
--     viene de un usuario logueado en la app, viene del reloj biométrico).
--   · NO valida GPS/geocerca: la presencia física ya la garantiza el reloj.
--   · reutiliza la misma detección automática entrada→salida→entrada2→salida2
--     y el mismo cálculo de "turno" planificado, para que tardanzas siga
--     funcionando igual que con el fichaje por celular.
--   · permiso de ejecución SOLO a service_role: nadie puede llamarla desde el
--     navegador con la clave pública para falsificar un fichaje. Únicamente la
--     Edge Function que recibe el webhook del reloj (con la service role key)
--     puede invocarla.
-- ============================================================================

-- 'biometrico' como método válido de fichaje (además de los que ya existían)
alter table public.fichajes drop constraint if exists fichajes_metodo_check;
alter table public.fichajes add constraint fichajes_metodo_check
  check (metodo in ('gps','gps_qr','nfc','manual','biometrico'));

create or replace function public.fichar_biometrico(
  p_dni  text,
  p_tipo text default null,              -- 'entrada' | 'salida' | null (auto)
  p_ts   timestamptz default now()
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p      public.personal;
  v_fecha  date := (p_ts at time zone 'America/Argentina/Buenos_Aires')::date;
  v_hora   time := (p_ts at time zone 'America/Argentina/Buenos_Aires')::time;
  v_lunes  date := date_trunc('week', (p_ts at time zone 'America/Argentina/Buenos_Aires')::date)::date;
  v_diakey text;
  v_reg    public.registros;
  v_tipo   text;
  v_col    text;
  v_last   timestamptz;
  v_turno  text;
  v_day    jsonb;
  v_vac    text;
  v_dt     text;
  v_e text; v_s2 text; v_e2 text; v_sal text;
begin
  -- 1) ¿DNI informado?
  if p_dni is null or btrim(p_dni) = '' then
    return jsonb_build_object('ok',false,'error','dni_faltante',
      'msg','El reloj no informó el DNI de la persona.');
  end if;

  -- 2) ¿Empleado válido y activo?
  select * into v_p from public.personal where dni = btrim(p_dni) and activo = true limit 1;
  if not found then
    return jsonb_build_object('ok',false,'error','empleado_no_encontrado',
      'msg','No hay ninguna persona activa con ese DNI en ChekApp.');
  end if;

  -- 3) Anti-doble: ¿fichó validado hace menos de 2 minutos? (rebotes del lector)
  select ts into v_last from public.fichajes
    where personal_id = v_p.id and validado = true
    order by ts desc limit 1;
  if v_last is not null and (p_ts - v_last) < interval '2 minutes' then
    return jsonb_build_object('ok',false,'error','cooldown',
      'msg','Ya se registró un movimiento de esta persona hace instantes.');
  end if;

  -- 4) Registro del día (resumen que ve el admin)
  select * into v_reg from public.registros
    where nombre = v_p.nombre and fecha = v_fecha limit 1;

  -- 5) Determinar entrada/salida automáticamente si no vino dado
  v_tipo := p_tipo;
  if v_tipo is null then
    if v_reg.id is null or v_reg.hora_entrada is null then v_tipo := 'entrada';
    elsif v_reg.hora_salida  is null then v_tipo := 'salida';
    elsif v_reg.hora_entrada2 is null then v_tipo := 'entrada';   -- 2º turno
    elsif v_reg.hora_salida2  is null then v_tipo := 'salida';    -- fin 2º turno
    else
      return jsonb_build_object('ok',false,'error','jornada_completa',
        'msg','Ya tenés entrada y salida registradas hoy.');
    end if;
  end if;

  -- 6) Columna destino en registros
  if v_tipo = 'entrada' then
    if v_reg.id is null or v_reg.hora_entrada is null then v_col := 'hora_entrada';
    else v_col := 'hora_entrada2'; end if;
  else
    if v_reg.hora_salida is null then v_col := 'hora_salida';
    else v_col := 'hora_salida2'; end if;
  end if;

  -- 7) Turno planificado (solo al crear el registro), leído de horarios_semanales
  v_diakey := case to_char(v_fecha,'ID')
    when '1' then 'lunes'   when '2' then 'martes' when '3' then 'miercoles'
    when '4' then 'jueves'  when '5' then 'viernes' when '6' then 'sabado'
    else 'domingo' end;
  begin
    select (elem -> v_diakey), (elem->>'vacaciones')
      into v_day, v_vac
      from public.horarios_semanales h
           cross join lateral jsonb_array_elements(
             case when jsonb_typeof(h.horarios) = 'array' then h.horarios else '[]'::jsonb end
           ) elem
     where h.semana_desde = v_lunes and elem->>'nombre' = v_p.nombre
     limit 1;
  exception when others then
    v_day := null; v_vac := null;
  end;

  v_turno := null;
  if v_vac = 'true' then
    v_turno := 'Vacaciones';
  elsif v_day is not null then
    v_dt := coalesce(v_day->>'tipo','normal');
    if    v_dt = 'flex'     then v_turno := 'Flex';
    elsif v_dt = 'guardia'  then v_turno := 'Guardia';
    elsif v_dt = 'licencia' then v_turno := 'Licencia';
    else
      v_e  := v_day->>'e';  v_sal := v_day->>'s';
      v_e2 := v_day->>'e2'; v_s2  := v_day->>'s2';
      if v_e is not null and v_e <> '' then
        v_turno := left(v_e,5) || case when v_sal is not null and v_sal<>'' then ' → '||left(v_sal,5) else '' end;
        if v_e2 is not null and v_e2 <> '' then
          v_turno := v_turno || ' | ' || left(v_e2,5) ||
                     case when v_s2 is not null and v_s2<>'' then ' → '||left(v_s2,5) else '' end;
        end if;
      end if;
    end if;
  end if;

  -- 8) Escribir en registros (INSERT si no existe, UPDATE de la columna si existe)
  if v_reg.id is null then
    insert into public.registros(area,nombre,rol,fecha,turno,hora_entrada,hora_salida,hora_entrada2,hora_salida2)
      values (v_p.area, v_p.nombre, v_p.rol, v_fecha, v_turno,
        case when v_col='hora_entrada'  then v_hora end,
        case when v_col='hora_salida'   then v_hora end,
        case when v_col='hora_entrada2' then v_hora end,
        case when v_col='hora_salida2'  then v_hora end);
  else
    execute format('update public.registros set %I = $1 where id = $2', v_col)
      using v_hora, v_reg.id;
  end if;

  -- 9) Guardar el fichaje validado (traza cruda, sin GPS, método = biometrico)
  insert into public.fichajes(personal_id,sede_id,tipo,ts,fecha,validado,metodo)
    values (v_p.id, v_p.sede_id, v_tipo, p_ts, v_fecha, true, 'biometrico');

  -- 10) Respuesta (la consume la Edge Function, para loguear/depurar)
  return jsonb_build_object(
    'ok',true,'tipo',v_tipo,'hora',to_char(v_hora,'HH24:MI'),
    'nombre',v_p.nombre,
    'msg', case when v_tipo='entrada' then 'Ingreso registrado' else 'Salida registrada' end);
end $$;

-- Solo el backend de confianza (Edge Function con la service role key) puede
-- invocarla. A propósito NO se otorga a anon/authenticated.
revoke all on function public.fichar_biometrico(text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.fichar_biometrico(text,text,timestamptz) to service_role;
