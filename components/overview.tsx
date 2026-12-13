"use client"

import { useId, useState } from "react"
import { CalendarDays, ChevronRight, CircleCheck, Clock3, ListFilter, TriangleAlert } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/reui/badge"
import { num } from "@/lib/client"
import { total, type Counts, type PageQuery, type Summary } from "@/shared/model"

type Metric = "total" | "indexed"
type Point = Summary["series"][number]
type Filter = (status: PageQuery["status"], coverage?: string) => void

const metrics = [
  { key: "total", title: "URLs monitoreadas" },
  { key: "indexed", title: "Indexadas" },
] as const
const color = (key: keyof Counts | "total") => "var(--chart-" + key + ")"
const value = (c: Counts, key: Metric) => (key === "total" ? total(c) : c.indexed)
const shortDay = (day: string) =>
  new Date(day + "T12:00:00Z")
    .toLocaleDateString("es-EC", { timeZone: "UTC", day: "numeric", month: "short" })
    .replace(".", "")
const daysApart = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000)

function curve(points: number[][]) {
  return points
    .map(([x, y], i) => {
      if (!i) return "M" + x + "," + y
      const [px, py] = points[i - 1]
      const dx = (x - px) * 0.36
      return "C" + (px + dx) + "," + py + " " + (x - dx) + "," + y + " " + x + "," + y
    })
    .join(" ")
}

function Trace({ coords, metric, shade = 0.14 }: { coords: number[][]; metric: Metric; shade?: number }) {
  const id = useId()
  const path = curve(coords)
  return (
    <>
      <defs>
        <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={color(metric)} stopOpacity={shade} />
          <stop offset="100%" stopColor={color(metric)} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path fill={"url(#" + id + ")"} d={path + " L" + coords.at(-1)![0] + ",100 L0,100Z"} />
      <path
        fill="none"
        stroke={color(metric)}
        strokeWidth={2.3}
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        d={path}
      />
    </>
  )
}

function Trend({ points }: { points: Point[] }) {
  const [active, setActive] = useState<number | null>(null)
  const first = points[0].day
  const span = daysApart(first, points.at(-1)!.day)
  const min = Math.min(...points.map((p) => p.indexed)),
    max = Math.max(...points.map(total))
  const rough = Math.max(1, ((max - min) * 1.15) / 4)
  const scale = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((n) => Math.ceil(n * scale)).find((n) => n >= rough)!
  const bottom = Math.max(0, Math.floor((min - step * 0.27) / step) * step)
  const lines = Math.max(3, Math.ceil((max + step * 0.2 - bottom) / step))
  const top = bottom + lines * step
  const x = (d: Point) => (100 * daysApart(first, d.day)) / span
  const y = (v: number) => (100 * (top - v)) / (top - bottom)
  const current = active === null ? null : points[active]
  const ticks = Math.min(span, 6)
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        {metrics.map((m) => (
          <span key={m.key} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-full" style={{ background: color(m.key) }} />
            {m.title}
          </span>
        ))}
      </div>
      <div className="flex gap-3 pt-2 pr-3 pb-6 text-xs text-muted-foreground tabular-nums">
        <div aria-hidden="true" className="relative w-10 shrink-0">
          {Array.from({ length: lines + 1 }, (_, i) => (
            <span
              className="absolute right-0 -translate-y-1/2"
              key={i}
              style={{ top: (100 * i) / lines + "%" }}
            >
              {num(top - step * i)}
            </span>
          ))}
        </div>
        <div
          className="relative h-49 min-w-0 flex-1 max-sm:h-40"
          role="slider"
          tabIndex={0}
          aria-label="Evolución diaria de las URLs"
          aria-valuemin={1}
          aria-valuemax={points.length}
          aria-valuenow={(active ?? points.length - 1) + 1}
          aria-valuetext={describe(current ?? points.at(-1)!)}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect()
            const pos = (100 * (event.clientX - rect.left)) / rect.width
            setActive(
              points.reduce(
                (closest, p, i) => (Math.abs(x(p) - pos) < Math.abs(x(points[closest]) - pos) ? i : closest),
                0,
              ),
            )
          }}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive(points.length - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={(event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
            event.preventDefault()
            setActive(
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? points.length - 1
                  : Math.min(
                      points.length - 1,
                      Math.max(0, (active ?? points.length - 1) + (event.key === "ArrowRight" ? 1 : -1)),
                    ),
            )
          }}
        >
          <svg
            className="size-full overflow-visible"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {Array.from({ length: lines + 1 }, (_, i) => (
              <line
                key={i}
                x1={0}
                x2={100}
                y1={(i * 100) / lines}
                y2={(i * 100) / lines}
                stroke="var(--border)"
                strokeDasharray="4 4"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {(["total", "indexed"] as const).map((key) => (
              <Trace
                key={key}
                metric={key}
                shade={0.12}
                coords={points.map((p) => [x(p), y(value(p, key))])}
              />
            ))}
          </svg>
          {Array.from({ length: ticks + 1 }, (_, i) => {
            const day = new Date(Date.parse(first) + 86400000 * Math.round((span * i) / ticks))
              .toISOString()
              .slice(0, 10)
            return (
              <span
                key={i}
                style={{ left: (100 * i) / ticks + "%" }}
                className={
                  "absolute top-full mt-3 whitespace-nowrap " +
                  (i === ticks ? "-translate-x-full" : i ? "-translate-x-1/2" : "") +
                  (i % 2 && i !== ticks ? " max-sm:hidden" : "")
                }
              >
                {shortDay(day)}
              </span>
            )
          })}
          {current && (
            <>
              <span
                className="absolute inset-y-0 border-l border-dashed border-muted-foreground"
                style={{ left: x(current) + "%" }}
              />
              {(["total", "indexed"] as const).map((key) => (
                <span
                  key={key}
                  className="absolute size-3 -translate-1/2 rounded-full border-2 border-card"
                  style={{
                    top: y(value(current, key)) + "%",
                    left: x(current) + "%",
                    background: color(key),
                  }}
                />
              ))}
              <span
                className="pointer-events-none absolute top-1/2 z-10 grid -translate-y-1/2 gap-1 rounded-lg border bg-popover p-3 text-popover-foreground"
                style={x(current) > 50 ? { right: 102 - x(current) + "%" } : { left: x(current) + 2 + "%" }}
              >
                <strong>{shortDay(current.day)}</strong>
                <span>{num(total(current))} URLs</span>
                <span>{num(current.indexed)} indexadas</span>
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
function describe(p: Point) {
  return shortDay(p.day) + ", " + num(total(p)) + " URLs, " + num(p.indexed) + " indexadas."
}

const categories = [
  { key: "indexed", title: "Indexadas" },
  { key: "excluded", title: "Sin indexar" },
  { key: "pending", title: "Pendientes" },
  { key: "unknown", title: "Sin veredicto" },
] as const

function percent(part: number, whole: number) {
  return (part / whole).toLocaleString("es-EC", { style: "percent", maximumFractionDigits: 1 })
}

function Coverage({ counts, onFilter }: { counts: Counts; onFilter: Filter }) {
  const count = total(counts)
  const reviewed = counts.indexed + counts.excluded
  const parts = categories.filter((c) => c.key !== "unknown" || counts.unknown > 0)
  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>Cobertura en Google</CardTitle>
        <Button variant="ghost" size="sm" onClick={() => onFilter("all")}>
          {num(count)} {count === 1 ? "URL" : "URLs"} <ChevronRight />
        </Button>
      </CardHeader>
      <CardContent className="flex flex-1 items-center justify-center gap-3 min-[430px]:gap-4 sm:gap-8 lg:gap-5 xl:gap-8">
        <div className="relative size-26 shrink-0 min-[375px]:size-30 sm:size-36 xl:size-40">
          <svg className="size-full -rotate-90" viewBox="0 0 120 120" aria-hidden="true">
            <circle r="52" cx="60" cy="60" fill="none" stroke="var(--muted)" strokeWidth="11" />
            {parts.map(({ key }, index) => {
              if (!counts[key]) return null
              const position =
                (parts.slice(0, index).reduce((sum, p) => sum + counts[p.key], 0) / count) * 100
              const size = (counts[key] * 100) / count
              const gap = size === 100 ? 0 : Math.min(0.85, size / 2)
              return (
                <circle
                  key={key}
                  r="52"
                  cx="60"
                  cy="60"
                  fill="none"
                  pathLength="100"
                  strokeWidth="11"
                  stroke={color(key)}
                  strokeDasharray={size - gap + " " + (100 - size + gap)}
                  strokeDashoffset={-position - gap / 2}
                />
              )
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5">
            <span className="text-lg font-semibold tracking-tight tabular-nums sm:text-2xl">
              {reviewed ? percent(counts.indexed, count) : "—"}
            </span>
            <span className="text-xs text-muted-foreground">{reviewed ? "Indexadas" : "Sin veredicto"}</span>
          </div>
        </div>
        <div className="grid w-full min-w-0 divide-y">
          {parts.map(({ key, title }) => (
            <button
              type="button"
              className="flex items-center gap-2 py-2.5 text-left transition-colors sm:py-3 hover:text-primary disabled:cursor-default disabled:text-muted-foreground"
              key={key}
              disabled={!counts[key]}
              onClick={() => onFilter(key)}
            >
              <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color(key) }} />
              <span className="min-w-0 flex-1">{title}</span>
              <span className="font-semibold tabular-nums">{num(counts[key])}</span>
              <span className="w-14 text-right text-xs text-muted-foreground tabular-nums max-[480px]:hidden">
                {percent(counts[key], count)}
              </span>
              <ChevronRight className="size-3.5 text-muted-foreground max-sm:hidden" />
            </button>
          ))}
        </div>
      </CardContent>
    </Card>
  )
}

function Reasons({ summary, onFilter }: { summary: Summary; onFilter: Filter }) {
  const { counts, exclusions, errors } = summary
  const pending = counts.pending + counts.unknown
  const complete = !pending && !errors
  return (
    <Card className="min-w-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>{counts.excluded ? "Motivos de exclusión" : "Estado de la revisión"}</CardTitle>
        {counts.excluded > 0 && (
          <Button size="sm" variant="ghost" onClick={() => onFilter("excluded")}>
            <ListFilter /> Ver {num(counts.excluded)} {counts.excluded === 1 ? "URL" : "URLs"}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-1 flex-col justify-center gap-3">
        {exclusions.length > 0 ? (
          <div className="grid max-h-52 gap-1 overflow-y-auto">
            {exclusions.map(({ coverage, count }) => (
              <button
                key={coverage}
                type="button"
                onClick={() => onFilter("excluded", coverage)}
                className="group grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-2 py-2 text-left transition-colors hover:text-primary"
              >
                <span className="font-medium wrap-anywhere">{coverage}</span>
                <span className="font-semibold tabular-nums">{num(count)}</span>
                <ChevronRight className="size-4 text-muted-foreground transition-colors group-hover:text-primary" />
                <span
                  aria-hidden="true"
                  className="col-span-full flex h-2 overflow-hidden rounded-full bg-muted"
                >
                  <span
                    className="rounded-full bg-primary"
                    style={{ width: (100 * count) / counts.excluded + "%" }}
                  />
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap items-start gap-3">
            <Badge variant={complete ? "success-light" : "secondary"} radius="full" size="xl">
              {complete ? <CircleCheck /> : <Clock3 />} {complete ? "Al día" : "En seguimiento"}
            </Badge>
            <div className="grid gap-1">
              <p className="font-medium">
                {complete ? "Google ha indexado todas las URLs" : "Aún faltan resultados"}
              </p>
              <p className="text-sm text-muted-foreground">
                {complete
                  ? "Aquí verás los motivos si alguna página sale del índice."
                  : "Consulta las páginas pendientes o revisa los errores de la última consulta."}
              </p>
            </div>
          </div>
        )}
        {errors > 0 ? (
          <Button variant="outline" size="sm" className="self-start" onClick={() => onFilter("errors")}>
            <TriangleAlert /> {num(errors)} con error de consulta
          </Button>
        ) : (
          exclusions.length > 0 && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              Selecciona un motivo para ver las páginas afectadas.
            </p>
          )
        )}
      </CardContent>
    </Card>
  )
}

export function Overview({
  summary,
  onFilter,
  today,
}: {
  summary: Summary
  onFilter: Filter
  today: string
}) {
  const [days, setDays] = useState("30")
  const period = (n: number) => summary.series.filter((p) => daysApart(p.day, today) < n)
  const choices = [7, 30, 90].filter((n) => period(n).length > 1)
  const range = choices.includes(Number(days)) ? Number(days) : choices[0]
  return (
    <>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <Coverage counts={summary.counts} onFilter={onFilter} />
        <Reasons summary={summary} onFilter={onFilter} />
      </div>
      {range && (
        <Card className="min-w-0">
          <CardHeader className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>Evolución de la indexación en Google</CardTitle>
            <Select value={String(range)} onValueChange={setDays}>
              <SelectTrigger aria-label="Período" size="sm">
                <CalendarDays />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {choices.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    Últimos {n} días
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardHeader>
          <CardContent>
            <Trend key={range} points={period(range)} />
          </CardContent>
        </Card>
      )}
    </>
  )
}
