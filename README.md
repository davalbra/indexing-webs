# Indexa · indexing-webs

Monitor privado de indexación para propiedades de Google Search Console. Usa Next.js, TypeScript, Tailwind CSS, ReUI y PostgreSQL en Neon. Funciona en local y en Vercel. Arranca sin sitios ni URLs y permite el acceso a una sola cuenta de Google.

## Puesta en marcha

1. Usa Node.js 24 y pnpm 11. Ejecuta `pnpm install --frozen-lockfile`. Sin credenciales, `pnpm dev` muestra la configuración inicial en [127.0.0.1:3400](http://127.0.0.1:3400).
2. Para producción, importa la rama que contiene el código en Vercel como proyecto Next.js. En Storage, crea o conecta Neon Postgres. Comprueba las variables de entorno del proyecto. Usa una base o rama separada para las vistas previas.
3. Crea `.env.local` a partir de [.env.example](.env.example) para el trabajo local. Configura la conexión directa de la base elegida y ejecuta `pnpm db:migrate`. El [esquema](db/schema.sql) crea las tablas vacías y los índices. Este paso se ejecuta explícitamente, fuera de la compilación.
4. Activa la [API de Search Console](https://console.cloud.google.com/apis/library/searchconsole.googleapis.com) y configura la pantalla de consentimiento. Crea un [cliente OAuth web](https://console.cloud.google.com/auth/clients). Registra exactamente `APP_URL` seguido de `/api/google/callback`. Para desarrollo usa `http://127.0.0.1:3400/api/google/callback`. En producción registra el dominio HTTPS estable de Vercel. Si el proyecto está en pruebas, añade al propietario como usuario de prueba.
5. Tras guardar las variables, reinicia Next.js o vuelve a desplegar en Vercel. Entra con la cuenta autorizada, selecciona una propiedad, añade URLs y pulsa **Revisar ahora**.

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

## Uso y límites

- Se pueden pegar URLs completas, cargar un archivo XML o indicar un sitemap HTTPS público de la propiedad. La importación admite índices, gzip, hasta 20 archivos y 10 000 URLs por operación. Se descartan duplicados y URLs ajenas. La importación es puntual.
- La [API de inspección](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect) consulta el índice conocido de Google. El permiso de Search Console es de solo lectura. También se solicitan identidad y correo para verificar el acceso. La aplicación no solicita indexación ni prueba una página en vivo.
- La cobertura compara las URLs indexadas con todas las monitoreadas. Las respuestas sin veredicto y las consultas pendientes se distinguen en el filtro. Un fallo de red conserva el último resultado válido. **Cambios** recoge las 100 últimas transiciones confirmadas entre indexada y sin indexar. Los avisos aparecen dentro del panel.
- [Vercel Cron](https://vercel.com/docs/cron-jobs/manage-cron-jobs) llama a `/api/cron` en producción cada día a las 12 UTC (07:00 de Ecuador continental). En local, `pnpm monitor` comprueba cada hora qué URLs siguen pendientes del día mientras el proceso esté activo. Para una sola pasada usa `pnpm monitor --once`.
- El monitor limita los intentos por propiedad a 600 por minuto y 2 000 en 24 horas. Cada ejecución dispone de hasta cuatro minutos. Se priorizan las páginas pendientes y las más antiguas. En sitios grandes completar una ronda puede llevar varios días. Otras aplicaciones pueden consumir parte de la [cuota de Google](https://developers.google.com/webmaster-tools/limits).
- **Cerrar sesión** conserva el monitoreo. **Desconectar Google** elimina el token guardado y conserva el historial. Para revocar el permiso en Google usa [Conexiones de la cuenta](https://myaccount.google.com/connections). Las aplicaciones externas [en fase de pruebas](https://developers.google.com/identity/protocols/oauth2#expiration) pueden necesitar una nueva autorización a los siete días.

## Verificación

- `pnpm check` ejecuta TypeScript y ESLint. `pnpm build` compila para producción. `pnpm start` sirve esa compilación en la interfaz local.
- `pnpm test` valida OAuth, el procesamiento de sitemaps, permisos y cifrado. Con `TEST_DATABASE_URL` apuntando a un Postgres de pruebas, también valida la cola, el historial, los límites y las importaciones en esquemas temporales aislados. Usa una base exclusiva de pruebas.
- `pnpm test:e2e` prueba la pantalla de configuración sin credenciales y el cierre de las rutas privadas. Requiere una compilación previa y Chrome o Chromium de Playwright. Permite indicar el ejecutable con `CHROME_PATH`.
