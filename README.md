# Indexa · indexing-webs

Monitor privado de indexación en Google Search Console y Yandex Webmaster, con rastreo y rendimiento en Microsoft Bing. Incluye alertas de pérdidas, sincronización diaria del sitemap, rendimiento web y visibilidad en la IA de Google, notificaciones de cambios con IndexNow y búsquedas manuales en Brave Search. Usa Next.js, TypeScript, Tailwind CSS, ReUI y PostgreSQL en Neon. Funciona en local y en Vercel. Arranca sin sitios ni URLs y permite el acceso a una sola cuenta de Google.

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
| `BING_WEBMASTER_API_KEY` | Clave opcional de Bing Webmaster Tools. Solo la leen el servidor y el monitor. |
| `YANDEX_WEBMASTER_TOKEN` | Token OAuth opcional de Yandex Webmaster. Guarda solo el valor del token, sin el prefijo `OAuth`. |
| `BRAVE_SEARCH_API_KEY` | Clave privada opcional del plan Search de Brave. |
| `BRAVE_SEARCH_EXPIRES_AT` | Fecha y hora de corte opcionales en UTC. Usa `AAAA-MM-DDTHH:mm:ssZ` o el mismo formato con tres dígitos de milisegundos. |
| `INDEXNOW_HOST` | Dominio HTTPS exacto del sitemap, por ejemplo `www.example.org`, sin protocolo ni ruta. |
| `INDEXNOW_KEY` | Clave de verificación pública de IndexNow. Debe coincidir con el nombre y contenido del archivo publicado. |
| `CRAWLER_HOST` | Nombre exacto del servidor que envía los accesos. Ejemplo `www.example.org`. |
| `CRAWLER_SECRET` | Secreto exclusivo de al menos 32 caracteres compartido con ese servidor para firmar cada acceso. |
| `APP_SECRET` | Secreto aleatorio para cifrar el token de Google y las cookies. Al cambiarlo debes volver a autorizar Google. |
| `CRON_SECRET` | Secreto independiente para autenticar la revisión diaria de Vercel. |
| `DATABASE_URL` | Conexión agrupada de Neon para la aplicación, con TLS. |
| `DATABASE_URL_UNPOOLED` | Conexión directa para aplicar el esquema. Solo se necesita en el entorno de migración. |

Genera `APP_SECRET` y `CRON_SECRET` por separado con `openssl rand -hex 32`. Guarda los valores en las variables privadas de Vercel o en `.env.local`. Evita el prefijo `NEXT_PUBLIC_`, los archivos de credenciales en el repositorio y los registros de códigos OAuth. Mantén la misma clave de cifrado en los procesos que compartan una base.

## Elegir las URLs de una propiedad

- **Sitemap** ofrece los [sitemaps enviados a Search Console](https://developers.google.com/webmaster-tools/v1/sitemaps/list) que pertenecen a la propiedad y admiten descarga por HTTPS. También acepta otra dirección HTTPS pública de la propiedad. Puedes elegir páginas de la vista previa cuando hay hasta 100 nuevas. Para listas mayores verás cinco ejemplos. Al confirmar se vuelve a leer el sitemap completo.
- **Google** consulta hasta 100 páginas con impresiones en [Search Analytics](https://developers.google.com/webmaster-tools/v1/searchanalytics/query), ordenadas por clics. Usa datos finales de los 28 días anteriores a hoy, según la hora del Pacífico. Las impresiones indican actividad pasada. Para conocer la indexación hay que inspeccionar la URL.
- **Pegar URLs** admite una dirección completa por línea. **Archivo XML** acepta un `urlset` en una solicitud de hasta 4 MB. Para índices o archivos gzip, usa la dirección del sitemap. El límite por importación es de 20 archivos y 10 000 URLs. Se descartan duplicados y direcciones ajenas a la propiedad.

La importación desde **Añadir URLs** es puntual. **Revisar al añadir** intenta inspeccionar hasta 50 URLs pendientes en 90 segundos. Desactívalo para importar sin consumir cuota de inspección. Puedes continuar con **Revisar pendientes**, repetir una ronda con **Revisar ahora** o consultar una sola página desde su detalle.

## Seguimiento diario del sitemap

Después de actualizar una instalación, aplica el esquema con `pnpm db:migrate`. Conserva los datos anteriores. En **Configuración → Sincronización del sitemap**, introduce la dirección HTTPS de la propiedad y pulsa **Activar y sincronizar**. Comprueba las URLs encontradas, añadidas y rechazadas. Si falla una descarga, puedes corregir el problema y reintentar desde la misma tarjeta.

La primera lectura incorpora todas las URLs válidas nuevas. Los siguientes ciclos recuerdan las direcciones ya vistas, incluso al cambiar de sitemap. Desaparecer del archivo no elimina el historial. Si quitas una página de Indexa, vuelve a importarla manualmente cuando quieras recuperarla. Desactivar la sincronización conserva las páginas. Pausar la propiedad detiene el trabajo automático.

El monitor reserva hasta 25 segundos para descargar los sitemaps de las propiedades pendientes antes de iniciar las revisiones diarias. Google y los vínculos compatibles de Bing y Yandex comparten las altas. Cada motor mantiene su cuota. IndexNow sigue comparando el HTML del sitemap de su dominio. Brave solo se consulta al enviar su formulario.

## Decidir qué páginas revisar

- **Rendimiento** compara los últimos 28 días completos con los 28 anteriores. Usa la primera fecha incompleta que informa [Search Analytics](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) en hora del Pacífico. Si falta, deja tres días de margen. Consulta los totales de la propiedad por separado. La API omite consultas anónimas y limita las filas. Usa **Páginas → Sin clics → Ver consultas** para investigar una oportunidad. La posición es un promedio de impresiones.
- **Visibilidad IA** consulta el [informe de IA generativa de Google](https://developers.google.com/search/blog/2026/12/search-console-api-ai-platforms) mediante `scope: generativeAi` para búsqueda web. Muestra los totales, hasta 250 páginas por periodo y la actividad diaria del periodo reciente. Estas cifras están incluidas en el rendimiento general. Evita sumarlas dos veces. Las comparaciones se leen a petición del propietario desde Search Console.
- **Priorizar en Google**, dentro del detalle de una URL, guarda hasta 25 páginas por propiedad en el resumen. Las que siguen pendientes aparecen primero. Abre la inspección enlazada para [pedir a Google otro rastreo](https://developers.google.com/search/docs/crawling-indexing/ask-google-to-recrawl?hl=es). La prioridad es local a Indexa. Google aplica su propia cuota y decide la inclusión en el índice.
- **Alertas** reúne pérdidas confirmadas en Google y Yandex. Los errores y veredictos desconocidos se omiten en la comparación. Cada pérdida mantiene su lectura independiente y muestra la primera recuperación posterior. La campana y el resumen muestran avisos pendientes al cargar o actualizar el panel. No se envían correos ni mensajes. Al desvincular Yandex se ocultan sus alertas sin borrar el historial.
- **Rastreo** resume las fechas de última visita que Google y Bing devolvieron en las inspecciones. También muestra los accesos comunicados por tu servidor. Un agente declarado por una petición puede estar suplantado. Los accesos no acreditan indexación ni citas de IA.

## Accesos de rastreadores desde tu servidor

Configura `CRAWLER_HOST` y `CRAWLER_SECRET` únicamente en Indexa y comparte el secreto con el servidor del sitio. Usa un secreto independiente generado con `openssl rand -hex 32`. Mantén los secretos fuera del HTML, el navegador y las vistas previas. Retira la clave para deshabilitar la recepción.

Envía un `POST` HTTPS a `APP_URL/api/crawlers` con `Content-Type: application/json` y `X-Crawler-Signature` igual al HMAC SHA-256 hexadecimal del cuerpo UTF-8 exacto, con la clave como texto. El cuerpo debe tener solo los cuatro campos de este ejemplo. Calcula la hora Unix en segundos justo antes de enviarlo.

```json
{"host":"www.example.org","path":"/guia/","bot":"Applebot","timestamp":1800000000}
```

El receptor comprueba host, ruta canónica sin parámetros, [agente permitido](shared/crawlers.ts), firma, máximo de 4 KiB y desfase de hasta 120 segundos. Responde 204 también para duplicados y URLs ausentes del inventario. Solo conserva página, agente y minuto para URLs HTTPS monitorizadas, con sitio activo y Google conectado. El panel cuenta una vez por minuto, agente y URL durante 28 días. El monitor elimina los registros de más de 90 días. Evita enviar IP, cabeceras originales o datos del visitante.

## Conectar Microsoft Bing

1. Si ya usabas la versión de Google, ejecuta `pnpm db:migrate` con la conexión directa de esa instalación. El esquema adicional conserva el inventario y las inspecciones de Google. En una instalación nueva basta con la migración del paso 3.
2. En [Bing Webmaster Tools](https://www.bing.com/webmasters/), añade y verifica el sitio o impórtalo desde Google Search Console. Abre **Settings → API access → API Key** y copia la [clave de tu cuenta](https://learn.microsoft.com/en-us/bingwebmaster/getting-access). La aplicación solo realiza consultas de lectura.
3. Define `BING_WEBMASTER_API_KEY` en `.env.local` y reinicia el servidor local y el monitor. Si usas Vercel, configura la misma variable privada en el entorno correspondiente y aplícala en el siguiente despliegue. Indexa obtiene la clave de ese entorno y nunca la envía al navegador ni la guarda en PostgreSQL.
4. En **Configuración → Microsoft Bing**, elige una propiedad verificada y pulsa **Vincular propiedad**. Indexa ordena las disponibles según las URLs que abarcan y prioriza coincidencias exactas si hay empate. Una propiedad raíz como `https://example.org/` incluye también `https://www.example.org/`. Se mantienen separados los demás subdominios, protocolos, puertos y rutas. Cada propiedad de Google admite un vínculo activo de Bing y viceversa. Las nuevas importaciones incluyen automáticamente las URLs compatibles. Quitar una URL elimina su historial de todos los motores en el monitor.
5. En **Resumen**, pulsa **Revisar en Bing**. Se priorizan las pendientes. La revisión del sitio también actualiza sus informes. Desde el detalle puedes consultar el rastreo de una sola página sin volver a descargar las estadísticas.

### Interpretar los resultados de Bing

- El [total en el índice](https://learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi.getcrawlstats?view=bing-webmaster-dotnet) abarca la propiedad de Bing completa. Puede ser mayor que el conjunto de URLs del monitor.
- [GetUrlInfo](https://learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi.geturlinfo?view=bing-webmaster-dotnet) aporta datos de descubrimiento, rastreo y HTTP. Ni el rastreo ni una respuesta HTTP 200 confirman que la página esté indexada. Para comprobarlo, usa la inspección de URL en Bing Webmaster Tools. La cobertura y los cambios de estado del panel corresponden a Google.
- **Posición en Bing** ordena las URLs de menor a mayor posición media en impresiones y deja las que carecen de posición al final. El detalle incluye clics, impresiones y la fecha del último registro disponible por URL. [GetPageStats](https://learn.microsoft.com/en-us/dotnet/api/microsoft.bing.webmaster.api.interfaces.iwebmasterapi.getpagestats?view=bing-webmaster-dotnet) se actualiza semanalmente. La ausencia de datos no indica una exclusión.
- **Desvincular propiedad** pausa Bing para ese sitio. El historial permanece disponible al volver a vincular la misma propiedad. Para pausar Bing en toda la instalación, retira la variable de entorno y reinicia los procesos. Se conservan los vínculos y el historial. Para revocar la clave en Microsoft, usa la sección de acceso a API de Bing y ten en cuenta que otras aplicaciones pueden depender de ella.

## Conectar Yandex Webmaster

1. Añade y [verifica tu sitio](https://yandex.com/support/webmaster/en/service/quick-start) en [Yandex Webmaster](https://webmaster.yandex.com/). Usa el protocolo, el subdominio y el puerto exactos de las URLs que sigues. Si tienes las tablas de Bing, el esquema ya es compatible. Para actualizar una instalación anterior, ejecuta `pnpm db:migrate`.
2. Con la misma cuenta de Webmaster, crea una aplicación en [Yandex OAuth](https://oauth.yandex.com/client/new/api) para [acceso a la API](https://yandex.com/dev/id/doc/en/register-api). Selecciona los permisos `webmaster:hostinfo` y `webmaster:verify` que indica la [guía de Webmaster](https://yandex.ru/dev/webmaster/doc/ru/tasks/how-to-get-oauth). Comprueba que la dirección de retorno sea `https://oauth.yandex.com/verification_code`. Indexa solo consulta datos con GET.
3. En **Configuración → Yandex Webmaster → Cómo obtener el token de Yandex**, escribe el Client ID público y pulsa **Autorizar en Yandex**. El enlace se genera en tu navegador. También puedes [solicitar el token manualmente](https://yandex.com/dev/id/doc/en/tokens/debug-token). Guarda el token en `YANDEX_WEBMASTER_TOKEN` en `.env.local` o en las variables privadas del servidor. Mantén el token y el Client Secret fuera del panel y de Git. Reinicia los procesos locales o aplica el cambio al siguiente despliegue.
4. En **Configuración** elige un sitio verificado y pulsa **Vincular Yandex**. En **Resumen**, pulsa **Revisar en Yandex** para actualizar el informe completo. El filtro de Yandex en **URLs** se puede combinar con el filtro de Google. Abre una URL para ver la fuente, las fechas, el motivo de exclusión y el historial disponibles.
5. Para renovar un token, sustituye su valor privado y reinicia los procesos. Retirar la variable pausa Yandex y conserva los vínculos. **Desvincular Yandex** detiene las consultas de esa propiedad y conserva los datos para una futura vinculación.

### Interpretar los resultados de Yandex

- Cuando Yandex devuelve [`HOST_NOT_LOADED`](https://yandex.com/dev/webmaster/doc/en/reference/errors), el sitio ya está verificado y los informes siguen en preparación. Indexa conserva las URLs pendientes y el último resultado válido. Puedes repetir la consulta con **Revisar en Yandex** o esperar al siguiente ciclo del monitor si está activo.
- La [información de páginas importantes](https://yandex.com/dev/webmaster/doc/en/reference/host-id-important-urls) permite distinguir las páginas incluidas, las excluidas y los motivos disponibles. En Webmaster puedes [seleccionar hasta 100 URLs por sitio](https://yandex.com/support/webmaster/en/service/tracking-url). El último rastreo y la fecha de la versión que figura en la búsqueda se muestran por separado.
- La [muestra de páginas en la búsqueda](https://yandex.com/dev/webmaster/doc/en/reference/hosts-indexing-insearch-samples) permite confirmar más inclusiones. En cada revisión, Indexa lee hasta 10 lotes de 100 ejemplos y termina antes si encuentra todas las URLs. Si faltan datos, la URL queda **Sin veredicto**. Una interrupción o una muestra truncada conserva los resultados anteriores de las URLs afectadas y muestra un aviso.
- Los [totales de la propiedad](https://yandex.com/dev/webmaster/doc/en/reference/host-id-summary) abarcan todo el sitio. El recuento del monitor corresponde solo a las URLs vinculadas. Las revisiones programadas intentan actualizar el informe de cada sitio activo una vez por día de Ecuador continental.

### Descubrimiento del sitemap en Yandex

Publica el sitemap y decláralo en `robots.txt` mediante una línea como `Sitemap: https://www.example.org/sitemap.xml`. [Yandex admite esta directiva](https://yandex.com/support/webmaster/en/robot-workings/sitemap) incluso cuando la sección de archivos Sitemap de Webmaster solo permite leer datos. La publicación y la lectura por el robot son pasos distintos.

## Avisar de cambios con IndexNow

1. Elige un único dominio con su sitemap público en `/sitemap.xml`. Crea una [clave de IndexNow](https://www.indexnow.org/documentation) de 8 a 128 caracteres alfanuméricos o guiones. Por ejemplo, genera una clave independiente con `openssl rand -hex 16`. Publícala como único contenido en UTF-8 de `https://www.example.org/CLAVE.txt`, sustituyendo `CLAVE` por ese valor. El archivo es público. Nunca reutilices un token de otro servicio.
2. Define `INDEXNOW_HOST` y `INDEXNOW_KEY` en el entorno privado del servidor y del monitor. Reinicia los procesos. En **Configuración → IndexNow** activa el dominio solo en la propiedad correspondiente. La primera lectura comprueba la clave, el sitemap y el HTML de cada página. Guarda las URLs y sus huellas SHA-256 en Postgres sin enviar avisos.
3. La [revisión diaria](server/scheduled.ts) y el botón **Comprobar y avisar** comparan el HTML de las páginas del sitemap con la última lectura. Solo se incluyen URLs HTTPS de ese dominio, sin parámetros ni fragmentos. Se notifican altas, cambios en el HTML y bajas que hayan salido del sitemap y devuelvan 404 o 410. Una URL que desaparece del sitemap pero sigue disponible queda sin confirmar. Usa esta función para páginas con HTML estable. Datos dinámicos como marcas de tiempo pueden producir avisos innecesarios.
4. Indexa agrupa los cambios en un envío a [IndexNow](https://www.indexnow.org/faq) para sus motores participantes, incluidos Bing y Yandex. HTTP 200 indica aceptación y 202 indica que falta validar la clave. Ninguno confirma indexación. Ante un fallo de envío se conserva la referencia para reintentar en la siguiente revisión. El panel muestra el último envío y cuántas comprobaciones quedaron sin confirmar.
5. **Pausar IndexNow** desvincula el dominio. La reactivación crea una referencia nueva. La pausa general del sitio solo detiene la revisión automática. La clave pública debe seguir disponible mientras el dominio esté activo. Para rotarla, publica primero el nuevo archivo, actualiza el entorno y comprueba que la revisión funcione antes de retirar el anterior.

## Consultar posiciones en Brave Search

1. En [Brave Search API](https://api-dashboard.search.brave.com/), activa **Search** y usa la clave de **API Keys**. Para usar solo el crédito gratuito de prepago, deja **Auto-reload** desactivado en **Credits balance** y selecciona **Free** en el límite de gasto de [Usage limits](https://api-dashboard.search.brave.com/app/subscriptions/usage-limits). Puedes fijar además un máximo mensual de solicitudes. Se aplica el primer límite que se alcance. [Brave explica los requisitos, límites y condiciones de conservación](https://api-dashboard.search.brave.com/documentation/resources/help-feedback).
2. Guarda el valor solo en `BRAVE_SEARCH_API_KEY` en `.env.local` o en el entorno del servidor. Reinicia Indexa. Sin clave, **Buscar en Brave** abre una búsqueda pública por dominio.
3. Cada envío del formulario en **Resumen → Brave Search** hace una [consulta web](https://api-dashboard.search.brave.com/api-reference/web/search/get) en español, sin restringir el país. El servidor compara hasta 20 resultados con las URLs de la propiedad y muestra las coincidencias y sus posiciones. La ausencia en la muestra no confirma una exclusión. Las consultas son manuales. Ni el monitor ni la carga del panel consumen crédito de Brave. Indexa no guarda las consultas ni los resultados.
4. Para limitar el uso en el tiempo, define `BRAVE_SEARCH_EXPIRES_AT` en el servidor de Indexa. Por ejemplo, `2030-04-15T18:09:00Z` bloquea nuevas consultas a partir de las 13:09 del 15 de abril de 2030 en Ecuador continental. La fecha se mantiene al reiniciar y al renovarse el saldo mensual. Una fecha inválida bloquea la API. Dejar la variable vacía permite consultas sin fecha de fin. El corte solo afecta a esta instalación de Indexa. El plan, la clave y los límites de pago se administran en Brave.

## Seguimiento y límites

- La [API de inspección](https://developers.google.com/webmaster-tools/v1/urlInspection.index/inspect) consulta el índice conocido de Google. El permiso de Search Console es de solo lectura. También se solicitan identidad y correo para verificar el acceso. La aplicación no solicita indexación ni prueba una página en vivo.
- La cobertura compara las URLs indexadas con todas las monitoreadas. Pulsa un motivo de exclusión para filtrar las páginas afectadas. El panel distingue URLs pendientes, respuestas sin veredicto y errores de consulta. Un fallo de red conserva el último resultado válido. **Cambios** recoge las 100 últimas transiciones confirmadas entre indexada y sin indexar. La gráfica de evolución aparece cuando hay datos de al menos dos días.
- [Vercel Cron](https://vercel.com/docs/cron-jobs/manage-cron-jobs) llama a `/api/cron` en producción cada día a las 12 UTC (07:00 de Ecuador continental). En local, `pnpm monitor` comprueba cada hora qué URLs siguen pendientes del día mientras el proceso esté activo. Para una sola pasada usa `pnpm monitor --once`.
- En Google, el monitor limita los intentos por propiedad a 600 por minuto y 2 000 en 24 horas. Cada ejecución dispone de hasta cuatro minutos. Se priorizan las páginas pendientes y las más antiguas. En sitios grandes completar una ronda puede llevar varios días. Otras aplicaciones pueden consumir parte de la [cuota de Google](https://developers.google.com/webmaster-tools/limits).
- En Bing, Indexa limita a 10 las inspecciones por minuto compartidas por la cuenta y a 1 000 las de cada propiedad en 24 horas. Consulta hasta dos URLs en paralelo y espera a que se libere cuota dentro del tiempo disponible. Son límites locales. El proveedor puede aplicar otros. Si rechaza la clave o limita la cuenta, se detiene la ronda de Bing. La revisión automática intenta descargar los informes de cada propiedad una vez por día de Ecuador continental. La pausa de un sitio se aplica a todos los motores.
- **Cerrar sesión** conserva el monitoreo. **Desconectar Google** elimina el token guardado, conserva el historial y pausa las revisiones de todos los motores hasta recuperar el acceso al panel. Para revocar el permiso en Google usa [Conexiones de la cuenta](https://myaccount.google.com/connections). Las aplicaciones externas [en fase de pruebas](https://developers.google.com/identity/protocols/oauth2#expiration) pueden necesitar una nueva autorización a los siete días.

## Integrar otro motor

La [cola de revisión](server/monitor.ts) consulta una URL por vez a través de [adaptadores de inspección](server/engine.ts) que definen sus límites y convierten las respuestas y los errores en resultados del panel. [Google](server/google.ts) aporta los veredictos definitivos y mantiene el inventario de URLs. [Bing](server/bing.ts) guarda el rastreo con estado común `unknown` y conserva los detalles específicos de su API. [Yandex](server/yandex-monitor.ts) consulta informes en bloque por sitio. Ambos flujos usan la misma [persistencia de inspecciones](server/inspections.ts).

Las tablas `engine_*` separan los vínculos, los resultados, el historial y los intentos de los motores adicionales. Se relacionan con las páginas originales mediante claves foráneas. Para incorporar otro proveedor, define su alcance y su adaptador, elige el flujo por URL o por sitio e intégralo en la [revisión programada](server/scheduled.ts). Comprueba con pruebas aisladas que los fallos de un motor preservan los resultados de los demás.

## Verificación

- `pnpm check` ejecuta TypeScript y ESLint. `pnpm build` compila para producción. `pnpm start` sirve esa compilación en la interfaz local.
- `pnpm test` valida OAuth, el procesamiento de sitemaps, permisos y cifrado. Con `TEST_DATABASE_URL` apuntando a un Postgres de pruebas, también valida la cola, el historial, los límites y las importaciones en esquemas temporales aislados. Usa una base exclusiva de pruebas.
- `pnpm test:e2e` requiere una compilación previa y Chrome o Chromium de Playwright. Permite indicar el ejecutable con `CHROME_PATH`. Prueba el panel sin configurar en el puerto 3410. Con `TEST_DATABASE_URL` también inicia una instancia en el 3411 con OAuth, Search Console, Bing, Yandex Webmaster, Brave Search e IndexNow simulados y un esquema temporal por prueba. Verifica la selección, importación, inspección, recuperación tras un fallo y desconexión sin usar la cuenta real. También valida la comparación en móvil, el orden por posición y el cron, la validación de cambios de IndexNow y el consumo explícito de consultas de Brave.
