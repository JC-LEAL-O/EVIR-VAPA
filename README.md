# Sistema de Auditoría, Viáticos y Control EVIR — Estación VAPA (Neon Cloud + Vercel)

Aplicación web para la auditoría diaria y multi-día de inspecciones **EVIR**, control de tramos por **Courier + Vehículo (ASN)**, validación de **viáticos (≥ 200 km y alarmas > 400 km)**, generación de **Acta Oficial Formato Revisión EVIR**, **Matriz de Asistencia y Cumplimiento** y **Mantenedor BBDD**, sincronizada en tiempo real con **Neon PostgreSQL** en **Vercel**.

## Estructura del Proyecto

```text
evir-vapa-auditoria/
├── index.html        # Aplicación principal completa + sincronización Neon Cloud + respaldo IndexedDB
├── api/
│   └── sync.js       # Función Serverless Vercel conectada a Neon PostgreSQL (DATABASE_URL / POSTGRES_URL)
├── vercel.json       # Configuración de despliegue estático en raíz + ruta /api/sync
├── package.json      # Dependencia oficial @neondatabase/serverless para la API de Neon
├── .gitignore        # Exclusión de respaldos locales (backups/) y archivos temporales en Git
├── .vercelignore     # Exclusión de carpetas locales al desplegar en Vercel
└── README.md         # Documentación y guía de verificación de Neon y Vercel
```

## Tablas Creadas Automáticamente en Neon PostgreSQL

Al abrir la aplicación en Vercel, `api/sync.js` crea y mantiene automáticamente dos tablas en tu base Neon (sin necesidad de ejecutar SQL manual):

1. **`evir_jornadas`**: Guarda **1 fila por cada fecha cargada (`day_iso`)**, con la cantidad exacta de eventos (`events_count`), el detalle completo inmutable (`events_json`), fecha de actualización y auditor responsable.
2. **`evir_config_state`**: Guarda en tiempo real `couriers`, `vehicles`, `diario_ov` (Matriz de Asistencia), `viatico_ov` (correcciones y cierre de actas), `holidays` y `audit_log`.

## Control de Acceso por Contraseña y Roles

El sistema cuenta con autenticación obligatoria al ingresar (validada mediante hash criptográfico SHA-256 con sal y tokens firmados HMAC-SHA256 en `/api/sync`):

- **Administrador (`ID N° 3630691`):** Acceso completo a las 8 pestañas, incluyendo **BBDD — Administración de Couriers y Vehículos**, eliminación de jornadas, restauración de respaldos/snapshots y configuración del nivel de permisos del perfil Usuario.
- **Usuario (`ID N° 4224225`):** Acceso operativo a Dashboard, Viáticos, Tabla EVIR, Acta Revisión, Matriz Diario, Flota e Historial por Courier (sin acceso a eliminación de jornadas ni edición de maestros BBDD). El Administrador puede alternar este perfil entre **Modo Operativo** y **Modo Solo Lectura** desde la pestaña 8.
- *Opcional en Vercel:* Si en el futuro deseas cambiar la contraseña global sin editar código, puedes definir la variable de entorno `EVIR_APP_PASSWORD` en **Vercel → Settings → Environment Variables**.

## Cómo Verificar que Neon Está Procesando Correctamente

1. **Desde la propia aplicación (en tu link `.vercel.app`):**
   - Inicia sesión con tu **ID N°** y contraseña.
   - En la esquina superior derecha verás tu insignia de rol (`👑 Admin` o `👤 Usuario`) y el botón **`🟢 Neon Cloud: XX días`**.
   - Haz clic sobre **`🟢 Neon Cloud`** para abrir el **Verificador en Vivo — Neon PostgreSQL**, donde podrás ver el servidor host de Neon, versión de PostgreSQL, sesión autenticada, latencia SQL en milisegundos, total de días y eventos guardados en `evir_jornadas`, y probar o forzar la sincronización con 1 clic.
2. **Desde el panel de Vercel / Neon:**
   - En Vercel entra a **Storage → tu base Neon → Open in Neon → Tables** y selecciona `evir_jornadas` para ver cada día cargado como una fila en la nube.
