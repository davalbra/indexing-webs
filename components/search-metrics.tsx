import { CardContent } from "@/components/ui/card"
import { date } from "@/lib/client"
import type { Metrics, SearchPeriod } from "@/shared/performance"

export type Metric = keyof Metrics
export const metrics = ["clicks", "impressions", "ctr", "position"] as const
export const names = { clicks: "Clics", impressions: "Impresiones", ctr: "CTR", position: "Posición media" }
const decimal = new Intl.NumberFormat("es-EC", { maximumFractionDigits: 2 })
const percent = new Intl.NumberFormat("es-EC", { style: "percent", maximumFractionDigits: 2 })
export const display = (metric: Metric, value: number | null) =>
  value == null ? "—" : (metric === "ctr" ? percent : decimal).format(value)
const period = ({ startDate, endDate }: SearchPeriod) =>
  date(startDate + "T12:00:00Z", false) + " – " + date(endDate + "T12:00:00Z", false)

export function change(metric: Metric, value: number | null, prior: number | null) {
  if (value === null || prior === null) return "—"
  const difference = (value - prior) * (metric === "ctr" ? 100 : 1)
  const amount = decimal.format(Math.abs(difference))
  if (amount === "0") return "="
  if (metric === "position") return (difference < 0 ? "Sube " : "Baja ") + amount
  return (difference > 0 ? "+" : "−") + amount + (metric === "ctr" ? " pp" : "")
}

type ReportPeriod = SearchPeriod & { total: Partial<Metrics> | null }

export function MetricsSummary({
  report,
  ai = false,
}: {
  report: { current: ReportPeriod; previous: ReportPeriod }
  ai?: boolean
}) {
  const { current, previous } = report
  return (
    <CardContent className="grid gap-3">
      <p role="status" className="flex flex-wrap gap-x-2 text-sm">
        <span className="font-medium">{period(current)}</span>
        <span className="text-muted-foreground">frente a {period(previous)} · Hora del Pacífico</span>
      </p>
      {!current.total && <p>Google no registró datos para este periodo.</p>}
      {(current.total || previous.total) && (
        <dl className={ai ? "grid grid-cols-3 gap-2" : "grid grid-cols-2 gap-4 sm:grid-cols-4"}>
          {metrics
            .filter((m) => !ai || m !== "position")
            .map((metric) => {
              const value = current.total?.[metric] ?? null
              const prior = previous.total?.[metric] ?? null
              return (
                <div className="grid gap-1 tabular-nums wrap-anywhere" key={metric}>
                  <dt className="text-muted-foreground">{names[metric]}</dt>
                  <dd className="text-xl font-semibold tracking-tight sm:text-2xl">
                    {display(metric, value)}
                  </dd>
                  <dd className="flex flex-wrap gap-x-2 text-xs">
                    <span className="text-muted-foreground">Antes {display(metric, prior)}</span>
                    {value !== null && prior !== null && <span>{change(metric, value, prior)}</span>}
                  </dd>
                </div>
              )
            })}
        </dl>
      )}
      <p className="text-xs text-muted-foreground">
        El CTR mide qué porcentaje de impresiones generó clics. Su cambio se expresa en puntos porcentuales
        (pp). {!ai && "La posición media mejora al acercarse a 1. "}El guion indica que falta el dato.
      </p>
    </CardContent>
  )
}
