"use client"

import { useEffect, useRef, useState } from "react"
import { ArrowUpRight, RefreshCw, Sparkles } from "lucide-react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { date, errorText, num, post } from "@/lib/client"
import { aiPageLimit, type AIReport, type AIMetrics } from "@/shared/ai"
import type { Site } from "@/shared/model"
import { display, names, MetricsSummary } from "./search-metrics"

const labels = ["impressions", "clicks", "ctr"] as const
const dayLabel = (day: string) => date(day + "T12:00:00Z", false)

function Activity({ report }: { report: AIReport }) {
  const [chosen, setChosen] = useState<string>()
  const { days, current } = report
  const byDay = new Map(days.map(({ day, metrics }) => [day, metrics]))
  const top = Math.max(...days.map(({ metrics }) => metrics.impressions), 1)
  const active = days.length ? (chosen ?? days.at(-1)?.day) : undefined
  if (!active) return null
  const title = (day: string, values?: AIMetrics) =>
    dayLabel(day) +
    " · " +
    (values
      ? num(values.impressions) +
        (values.impressions === 1 ? " impresión" : " impresiones") +
        " · " +
        num(values.clicks) +
        (values.clicks === 1 ? " clic" : " clics")
      : "Sin datos")
  return (
    <Card>
      <CardHeader className="gap-1.5">
        <CardTitle>Impresiones por día</CardTitle>
        <p className="text-xs text-muted-foreground">
          Selecciona una fecha en el gráfico o usa las flechas del teclado.
        </p>
        <CardDescription aria-live="polite">{title(active, byDay.get(active))}</CardDescription>
      </CardHeader>
      <CardContent>
        <div
          className="flex h-28 items-end gap-px border-b sm:gap-1"
          role="group"
          aria-label="Actividad diaria en IA"
        >
          {Array.from({ length: 28 }, (_, index) => {
            const day = new Date(Date.parse(current.startDate) + 86400000 * index).toISOString().slice(0, 10)
            const values = byDay.get(day)
            return (
              <button
                type="button"
                key={day}
                aria-label={title(day, values)}
                aria-pressed={active === day}
                tabIndex={active === day ? 0 : -1}
                onKeyDown={(event) => {
                  const adjacent =
                    event.key === "ArrowRight"
                      ? event.currentTarget.nextElementSibling
                      : event.key === "ArrowLeft"
                        ? event.currentTarget.previousElementSibling
                        : null
                  if (adjacent instanceof HTMLButtonElement) {
                    event.preventDefault()
                    adjacent.focus()
                  }
                }}
                onFocus={() => setChosen(day)}
                onClick={() => setChosen(day)}
                title={title(day, values)}
                className="group flex h-full min-w-0 flex-1 items-end rounded-t-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-muted"
              >
                <span
                  className={
                    values
                      ? "w-full rounded-t-sm bg-primary/65 group-hover:bg-primary"
                      : "h-0.5 w-full bg-border"
                  }
                  style={
                    values
                      ? {
                          height: Math.max(3, (values.impressions * 100) / top) + "%",
                          background: active === day ? "var(--primary)" : undefined,
                        }
                      : undefined
                  }
                />
              </button>
            )
          })}
        </div>
        <div className="mt-2 flex justify-between gap-2 text-xs text-muted-foreground">
          <span>{dayLabel(current.startDate)}</span>
          <span>{dayLabel(current.endDate)}</span>
        </div>
      </CardContent>
    </Card>
  )
}

function AIPages({ pages }: Pick<AIReport, "pages">) {
  const [shown, setShown] = useState(10)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Páginas que aparecieron en respuestas de IA</CardTitle>
        <CardDescription>
          Las cifras de «Antes» corresponden a los 28 días previos. Google puede agrupar varios enlaces del
          sitio en una misma impresión.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <ul className="divide-y border-t">
          {pages.slice(0, shown).map(({ url, current, previous }) => (
            <li key={url} className="grid items-center gap-3 py-4 md:grid-cols-2">
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="flex min-w-0 items-baseline gap-1 font-medium wrap-anywhere hover:text-primary hover:underline"
              >
                <bdi>{url}</bdi> <ArrowUpRight className="size-3.5 shrink-0" aria-hidden />
              </a>
              <dl className="grid grid-cols-3 gap-1 tabular-nums">
                {labels.map((m) => (
                  <div key={m} className="grid gap-0.5 wrap-anywhere">
                    <dt className="text-xs text-muted-foreground">{names[m]}</dt>
                    <dd className="font-semibold">{display(m, current?.[m] ?? null)}</dd>
                    <dd className="text-xs text-muted-foreground">
                      Antes {display(m, previous?.[m] ?? null)}
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
        {shown < pages.length && (
          <Button
            variant="outline"
            size="sm"
            className="justify-self-start"
            onClick={() => setShown((n) => n + 10)}
          >
            Ver más páginas
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          Hasta {num(aiPageLimit)} páginas por periodo. El guion indica que Google no devolvió esa página en
          el desglose.
        </p>
      </CardContent>
    </Card>
  )
}

export function AIVisibility({ site, busy }: { site: Site; busy: boolean }) {
  const [report, setReport] = useState<AIReport>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  async function load() {
    if (busy || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setLoading(true)
    setError("")
    try {
      const data = await post<AIReport>("ai-visibility", { siteId: site.id }, controller.signal)
      if (!controller.signal.aborted) setReport(data)
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorText(reason))
    } finally {
      pending.current = null
      if (!controller.signal.aborted) setLoading(false)
    }
  }
  return (
    <section className="grid min-w-0 gap-4" aria-label="Visibilidad en IA de Google" aria-busy={loading}>
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid min-w-0 flex-1 basis-64 gap-1">
            <CardTitle className="flex items-center gap-2">
              <Sparkles className="size-4 shrink-0" aria-hidden /> Respuestas de Google con IA
            </CardTitle>
            <CardDescription>
              Enlaces de tu sitio en las vistas creadas con IA y en el Modo IA de la búsqueda web. Estos datos
              forman parte del rendimiento general de Google.
            </CardDescription>
          </div>
          <Button
            type="button"
            size="sm"
            variant={report ? "outline" : "default"}
            disabled={busy || loading}
            onClick={load}
          >
            {loading ? <Spinner /> : report && <RefreshCw aria-hidden />}
            <span aria-live="polite">
              {loading ? "Consultando…" : report ? "Actualizar" : "Consultar visibilidad en IA"}
            </span>
          </Button>
        </CardHeader>
        {error && (
          <CardContent role="alert" className="text-warning-foreground">
            {error}
          </CardContent>
        )}
        {report && <MetricsSummary report={report} ai />}
      </Card>
      {report && <Activity key={report.current.startDate} report={report} />}
      {!!report?.pages.length && <AIPages key={report.current.endDate} pages={report.pages} />}
      <p className="text-xs leading-relaxed text-muted-foreground">
        <a
          className="text-primary hover:underline"
          target="_blank"
          rel="noreferrer"
          href="https://developers.google.com/search/blog/2026/12/search-console-api-ai-platforms"
        >
          Search Console
        </a>{" "}
        informa clics, impresiones y CTR. Google no publica una posición media ni las palabras clave de estas
        respuestas en su API. Las visitas de los rastreadores se muestran aparte en Rastreo.
      </p>
    </section>
  )
}
