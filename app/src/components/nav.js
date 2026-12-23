// Navegación central del sistema. La usan la barra lateral y el tablero de Inicio.
// admin:true → solo visible para administradores.
import { Icon } from './icons.jsx'

export const NAV = [
  { to: '/', label: 'Inicio', icon: Icon.Home, end: true },
  // Fichar queda oculto en esta empresa: el ingreso/egreso se registra por el
  // reloj biométrico Hikvision (ver sql/fase_biometrico_reloj.sql), no por celular.
  { to: '/avisos', label: 'Avisos', icon: Icon.Bell, badge: 'avisos' },
  { to: '/solicitudes', label: 'Solicitudes', icon: Icon.Inbox, badge: 'solicitudes' },
  { to: '/equipo', label: 'Mi equipo', icon: Icon.Users, lider: true },
  { to: '/registros', label: 'Registros', icon: Icon.File, admin: true },
  { to: '/personal', label: 'Personal', icon: Icon.Users, admin: true },
  { to: '/horarios', label: 'Horarios', icon: Icon.Calendar, admin: true },
  { to: '/informes', label: 'Informes', icon: Icon.Chart, admin: true },
  { to: '/configuracion', label: 'Configuración', icon: Icon.Settings, admin: true },
]
