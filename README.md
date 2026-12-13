# Indexa · indexing-webs

Monitor privado de indexación para propiedades de Google Search Console. Usa Next.js, TypeScript, Tailwind CSS, ReUI y PostgreSQL en Neon. Funciona en local y en Vercel. Arranca sin sitios ni URLs y permite el acceso a una sola cuenta de Google.

## Puesta en marcha

1. Usa Node.js 24 y pnpm 11. Ejecuta `pnpm install --frozen-lockfile`. Sin credenciales, `pnpm dev` muestra la configuración inicial en [127.0.0.1:3400](http://127.0.0.1:3400).
2. Para producción, importa la rama que contiene el código en Vercel como proyecto Next.js. En Storage, crea o conecta Neon Postgres. Comprueba las variables de entorno del proyecto. Usa una base o rama separada para las vistas previas.
3. Crea `.env.local` a partir de [.env.example](.env.example) para el trabajo local. Configura la conexión directa de la base elegida y ejecuta `pnpm db:migrate`. El [esquema](db/schema.sql) crea las tablas vacías y los índices. Este paso se ejecuta explícitamente, fuera de la compilación.
4. Activa la [API de Search Console](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com) y configura la pantalla de consentimiento. Crea un [cliente OAuth web](https://console.cloud.google.com/auth/clients). Registra exactamente `APP_URL` seguido de `/api/google/callback`. Para desarrollo usa `http://127.0.0.1:3400/api/google/callback`. En producción registra el dominio HTTPS estable de Vercel. Si el proyecto está en pruebas, añade al propietario como usuario de prueba.
5. Tras guardar las variables, reinicia Next.js o vuelve a desplegar en Vercel. Entra con la cuenta autorizada, selecciona una propiedad de dominio o prefijo de URL y elige las páginas que quieres seguir. Pulsa **Añadir y revisar** para consultar el primer lote.

## Variables privadas del servidor

| Variable | Valor |
| --- | --- |
| `APP_URL` | Origen exacto del panel, sin ruta ni parámetros. |
| `ADMIN_EMAIL` | Correo verificado de la única cuenta permitida. La primera conexión vincula su identificador de Google a la base. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Datos del cliente OAuth web. |
| `APP_SECRET` | Secreto aleatorio para cifrar credenciales y cookies. Al cambiarlo debes volver a autorizar Google. |
| `CRON_SECRET` | Secreto independiente para autenticar la revisión diaria de Vercel. |
| `DATABASE_URL` | Conexión agrupada de Neon para la aplicación, con TLS. |
| `DATABASE_URL_UNPOOLED` | Conexión directa para aplicar el esquema. Solo se necesita en el entorno de migración. |

Genera cada secreto por separado con `openssl rand -hex 32`. Guarda los valores en las variables privadas de Vercel o en `.env.local`. Evita el prefijo `NEXT_PUBLIC_`, los archivos de credenciales en el repositorio y los registros de códigos OAuth. Mantén la misma clave de cifrado en los procesos que compartan una base.

## Elegir las URLs de una propiedad

- **Sitemap** ofrece los [sitemaps enviados a Search Console](https://developers.google.com/webmaster-tools/v1/sitemaps/list) que pertenecen a la propiedad y admiten descarga por HTTPS. También acepta otra dirección HTTPS pública de la propiedad. Puedes elegir páginas de la vista previa cuando hay hasta 100 nuevas. Para listas mayores verás cinco ejemplos. Al confirmar se vuelve a leer el sitemap completo.
- **Google** consulta hasta 100 páginas con impresiones en [Search Analytics](https://developers.google.com/webmaster-tools/v1/searchanalytics/query), ordenadas por clics. Usa datos finales de los 28 días anteriores a hoy, según la hora del Pacífico. Las impresiones indican actividad pasada. Para conocer la indexación hay que inspeccionar la URL.
- **Pegar URLs** admite una dirección completa por línea. **Archivo XML** acepta un `urlset` en una solicitud de hasta 4 MB. Para índices o archivos gzip, usa la dirección del sitemap. El límite por importación es de 20 archivos y 10 000 URLs. Se descartan duplicados y direcciones ajenas a la propiedad.

La importación es puntual. **Revisar al añadir** intenta inspeccionar hasta 50 URLs pendientes en 90 segundos. Desactívalo para importar sin consumir cuota de inspección. Puedes continuar con **Revisar pendientes**, repetir una ronda con **Revisar ahora** o consultar una sola página desde su detalle.

## Seguimiento y límites

- La [API de inspección](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect) consulta el índice conocido de Google. El permiso de Search Console es de solo lectura. También se solicitan identidad y correo para verificar el acceso. La aplicación no solicita indexación ni prueba una página en vivo.
- La cobertura compara las URLs indexadas con todas las monitoreadas. Pulsa un motivo de exclusión para filtrar las páginas afectadas. El panel distingue URLs pendientes, respuestas sin veredicto y errores de consulta. Un fallo de red conserva el último resultado válido. **Cambios** recoge las 100 últimas transiciones confirmadas entre indexada y sin indexar. La gráfica de evolución aparece cuando hay datos de al menos dos días.
- [Vercel Cron](https://vercel.com/docs/cron-jobs/manage-cron-jobs) llama a `/api/cron` en producción cada día a las 12 UTC (07:00 de Ecuador continental). En local, `pnpm monitor` comprueba cada hora qué URLs siguen pendientes del día mientras el proceso esté activo. Para una sola pasada usa `pnpm monitor --once`.
- El monitor limita los intentos por propiedad a 600 por minuto y 2 000 en 24 horas. Cada ejecución dispone de hasta cuatro minutos. Se priorizan las páginas pendientes y las más antiguas. En sitios grandes completar una ronda puede llevar varios días. Otras aplicaciones pueden consumir parte de la [cuota de Google](https://developers.google.com/webmaster-tools/limits).
- **Cerrar sesión** conserva el monitoreo. **Desconectar Google** elimina el token guardado y conserva el historial. Para revocar el permiso en Google usa [Conexiones de la cuenta](https://myaccount.google.com/connections). Las aplicaciones externas [en fase de pruebas](https://developers.google.com/identity/protocols/oauth2#expiration) pueden necesitar una nueva autorización a los siete días.

## Integrar otro motor

Google es el único motor activo. El panel, el cron y el monitor local usan la misma [cola de revisión](server/monitor.ts). La interfaz [`InspectionEngine`](server/engine.ts) define la inspección, los límites por propiedad y el tratamiento de errores. El [adaptador de Google](server/google.ts) traduce cada veredicto a `indexed`, `excluded` o `unknown`. Si se revoca la autorización, detiene la ronda para todas las propiedades de esa conexión.

La autenticación del panel y el descubrimiento de propiedades siguen ligados a Google. Antes de habilitar varios motores a la vez, hay que distinguir en la base de datos las conexiones y propiedades de cada motor para que una misma URL tenga cuotas e historiales independientes.

## Verificación

- `pnpm check` ejecuta TypeScript y ESLint. `pnpm build` compila para producción. `pnpm start` sirve esa compilación en la interfaz local.
- `pnpm test` valida OAuth, el procesamiento de sitemaps, permisos y cifrado. Con `TEST_DATABASE_URL` apuntando a un Postgres de pruebas, también valida la cola, el historial, los límites y las importaciones en esquemas temporales aislados. Usa una base exclusiva de pruebas.
- `pnpm test:e2e` requiere una compilación previa y Chrome o Chromium de Playwright. Permite indicar el ejecutable con `CHROME_PATH`. Prueba el panel sin configurar en el puerto 3410. Con `TEST_DATABASE_URL` también inicia una instancia en el 3411 con OAuth y Search Console simulados y un esquema temporal por prueba. Verifica la selección, importación, inspección, recuperación tras un fallo y desconexión sin usar la cuenta real.
