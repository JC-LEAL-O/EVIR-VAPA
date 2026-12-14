# Sistema de Auditoría, Viáticos y Control EVIR — Estación VAPA

Aplicación web estática autocontenida para la auditoría diaria y multi-día de inspecciones **EVIR**, control de tramos por **Courier + Vehículo (ASN)**, validación de **viáticos (≥ 200 km y alarmas > 400 km)**, generación de **Acta Oficial Formato Revisión EVIR**, **Matriz de Asistencia y Cumplimiento** y **Mantenedor BBDD** con trazabilidad inmutable.

## Estructura del Proyecto

Se conserva la estructura directa en raíz para ejecución local inmediata y despliegue estático sin pasos de compilación:

```text
evir-vapa-auditoria/
├── index.html        # Aplicación principal completa (HTML + CSS + JS + IndexedDB/LocalStorage)
├── vercel.json       # Configuración de despliegue estático, cabeceras y rutas en Vercel
├── package.json      # Metadatos del proyecto y script opcional de previsualización local
├── .gitignore        # Exclusión de respaldos locales (backups/) y archivos temporales en Git
├── .vercelignore     # Exclusión de carpetas locales al desplegar en Vercel
└── README.md         # Documentación y guía de despliegue en GitHub y Vercel
```

## Persistencia y Capacidad Multi-Mes / Multi-Año

- **Motor Dual `IndexedDB` (`VapaEvirDB`) + `localStorage`:** Las jornadas EVIR históricas, puntos de restauración (*Snapshots*) y respaldos de migración se almacenan en `IndexedDB`, superando el límite de 5 MB de `localStorage` para soportar meses y años completos de operación continua.
- **Importación Multi-Archivo y Multi-Formato:** Soporta carga simultánea de múltiples archivos `.xlsx`, `.xls` y `.csv`, seriales numéricos de Excel, fechas `DD/MM/YYYY`, `MM/DD/YYYY`, `YYYY-MM-DD`, años de 2 o 4 dígitos y meses en texto, evitando duplicados automáticamente.
- **Portabilidad entre equipos:** Desde la pestaña **8. BBDD** puedes exportar y restaurar toda la base histórica mediante archivo `.json` (**Descargar Respaldo / Restaurar**).

---

## Cómo subir a GitHub y desplegar en Vercel

### Opción A: Desde la web de GitHub / GitHub Desktop (sin consola)

1. Crea un nuevo repositorio en [GitHub](https://github.com/new) (por ejemplo, `evir-vapa-auditoria`, recomendado como **Private**).
2. Sube los archivos de la carpeta `evir-vapa-auditoria` (`index.html`, `vercel.json`, `package.json`, `.gitignore`, `.vercelignore`, `README.md`) arrastrándolos en **"uploading an existing file"** o abriendo la carpeta con **GitHub Desktop** y presionando **Publish repository**.
3. Ingresa a [Vercel](https://vercel.com/new), haz clic en **Add New → Project** e importa el repositorio `evir-vapa-auditoria` desde GitHub.
4. Deja las opciones por defecto (**Framework Preset:** `Other`, **Root Directory:** `./`) y presiona **Deploy**.

### Opción B: Con comandos Git en terminal

```bash
git init
git add .
git commit -m "feat: sistema EVIR VAPA listo para GitHub y Vercel"
git branch -M main
git remote add origin https://github.com/<TU_USUARIO>/evir-vapa-auditoria.git
git push -u origin main
```

Luego conecta el repositorio en [Vercel](https://vercel.com/new) y cada nuevo `git push` actualizará automáticamente la aplicación publicada.
