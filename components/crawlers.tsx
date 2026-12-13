import { useEffect, useState } from "react"
import { ChevronRight, RotateCw } from "lucide-react"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { date, errorText, num, post } from "@/lib/client"
import type { CrawlGroup, CrawlPage, CrawlReport } from "@/shared/crawlers"
import type { Site } from "@/shared/model"

type Props = { site: Site; busy: boolean; open: (pageId: number) => void }
const urls = (n: number) => num(n) + (n === 1 ? " URL" : " URLs")
const events = (n: number) => num(n) + (n === 1 ? " registro" : " registros")

function Recent({ group, open }: { group: CrawlGroup; open: Props["open"] }) {
  return (
    <div className="grid min-w-0 gap-2">
      {group.pages > group.recent.length && (
        <p className="text-xs text-muted-foreground">
          Se muestran las {urls(group.recent.length)} más recientes.
        </p>
      )}
      <ul className="min-w-0 divide-y border-t">
        {group.recent.map((row: CrawlPage & { events?: number }) => (
          <li key={row.pageId} className="grid min-w-0 gap-1 py-2">
            <button
              type="button"
              title={row.url}
              aria-label={"Ver detalle de " + row.url}
              onClick={() => open(row.pageId)}
              className="flex min-w-0 items-center gap-1 text-left font-medium transition-colors hover:text-primary focus-visible:outline-ring"
            >
              <span className="min-w-0 truncate" dir="rtl">
                <bdi dir="ltr">{row.url}</bdi>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </button>
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <time dateTime={row.lastCrawl}>{date(row.lastCrawl)}</time>
              {row.events !== undefined && <span>{events(row.events)}</span>}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Engine({ name, group, open }: { name: string; group: CrawlGroup | null; open: Props["open"] }) {
  return (
    <section className="grid min-w-0 content-start gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{name}</h3>
        {!!group?.pages && <Badge variant="info-light">{urls(group.pages)}</Badge>}
      </div>
      {group?.pages ? (
        <Recent group={group} open={open} />
      ) : (
        <p className="text-muted-foreground">
          {group
            ? "Sin fechas de rastreo. Revisa las URLs desde el resumen."
            : "Vincula Bing en Configuración para consultar sus rastreos."}
        </p>
      )}
    </section>
  )
}

function ServerAccess({ report, site, open }: { report: CrawlReport; site: Site; open: Props["open"] }) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>Accesos al servidor en los últimos 28 días</CardTitle>
        <CardDescription>
          Cada agente declara su nombre. Estos accesos no verifican su identidad ni prueban que una IA haya
          citado la página. Indexa cuenta un registro por agente, URL y minuto.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        {!site.enabled ? (
          <p>El registro está en pausa. Reactiva el sitio para recibir nuevos accesos.</p>
        ) : !report.host ? (
          <p className="wrap-anywhere">
            Configura CRAWLER_HOST y CRAWLER_SECRET en Indexa y envía los accesos desde el servidor de tu
            sitio.
          </p>
        ) : (
          <p className="text-muted-foreground wrap-anywhere">
            El receptor está configurado para <bdi>{report.host}</bdi>. Solo se registran las URLs HTTPS del
            monitor.
          </p>
        )}
        {!report.agents.length ? (
          <p role="status">Sin registros de acceso en este periodo.</p>
        ) : (
          <div className="grid min-w-0 divide-y">
            {report.agents.map((agent, index) => (
              <details key={agent.bot} open={index === 0} className="min-w-0 py-3">
                <summary className="cursor-pointer text-sm">
                  <span className="font-semibold">{agent.bot}</span>{" "}
                  <span className="text-muted-foreground tabular-nums">
                    · {events(agent.events)} · {urls(agent.pages)} · Último acceso{" "}
                    {date(agent.recent[0].lastCrawl)}
                  </span>
                </summary>
                <div className="pt-3">
                  <Recent group={agent} open={open} />
                </div>
              </details>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function Crawlers({ site, busy, open }: Props) {
  const [refresh, setRefresh] = useState(0)
  const [response, setResponse] = useState<{
    site: Site
    refresh: number
    report?: CrawlReport
    error?: string
  }>()
  const current = response?.site.id === site.id ? response : undefined
  const loading = current?.site !== site || current.refresh !== refresh
  const report = current?.report
  useEffect(() => {
    const controller = new AbortController()
    post<CrawlReport>("crawl-report", { siteId: site.id }, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) setResponse({ site, refresh, report })
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResponse({ site, refresh, error: errorText(error) })
      })
    return () => controller.abort()
  }, [site, refresh])
  return (
    <section aria-label="Rastreadores" aria-busy={loading} className="grid min-w-0 gap-4">
      <Card className="min-w-0">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid min-w-0 flex-1 basis-64 gap-1">
            <CardTitle>Rastreos informados por los buscadores</CardTitle>
            <CardDescription>
              Cada URL muestra la última fecha de rastreo que comunicó el buscador, aunque la inspección más
              reciente la omita. Un rastreo no confirma la indexación.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || loading}
            onClick={() => setRefresh((v) => v + 1)}
          >
            <RotateCw />
            {loading ? "Cargando…" : current?.error ? "Reintentar" : "Actualizar"}
          </Button>
        </CardHeader>
        <CardContent>
          {report ? (
            <div className="grid min-w-0 gap-6 md:grid-cols-2">
              <Engine name="Google" group={report.google} open={open} />
              <Engine name="Bing" group={report.bing} open={open} />
            </div>
          ) : loading ? (
            <div className="grid gap-6 md:grid-cols-2">
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          ) : (
            <Alert variant="destructive">
              <AlertDescription>{current?.error}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
      {report ? (
        <ServerAccess report={report} site={site} open={open} />
      ) : (
        loading && <Skeleton className="h-36" />
      )}
    </section>
  )
}
