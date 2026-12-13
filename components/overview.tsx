"use client"

import { useId, useState } from "react"
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarDays,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  Files,
  ChartNoAxesCombined,
} from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Badge } from "@/components/reui/badge"
import { num } from "@/lib/client"
import { total, type Counts, type PageQuery, type Summary } from "@/shared/model"

type Metric = "total" | "indexed" | "excluded" | "pending"
type Point = Summary["series"][number]
type Filter = (status: PageQuery["status"]) => void

const metrics = [
  { key: "total", title: "URLs monitoreadas", icon: Files, status: "all" },
  { key: "indexed", title: "Indexadas", icon: CircleCheck, status: "indexed" },
  { key: "excluded", title: "Sin indexar", icon: CircleMinus, status: "excluded" },
  { key: "pending", title: "Por revisar", icon: CircleDashed, status: "unconfirmed" },
] as const
const color = (key: Metric) => "var(--chart-" + key + ")"
const value = (c: Counts, key: Metric) =>
  key === "total" ? total(c) : key === "pending" ? c.pending + c.unknown : c[key]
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

function Spark({ points, metric }: { points: Point[]; metric: Metric }) {
  const data = points.slice(-16).map((c) => value(c, metric))
  const min = Math.min(...data),
    span = Math.max(...data) - min
  if (data.length < 2) return null
  const coords = data.map((n, i) => [(i * 100) / (data.length - 1), span ? 80 - ((n - min) * 70) / span : 50])
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="h-10 w-full max-w-25 min-w-0 overflow-visible"
    >
      <Trace coords={coords} metric={metric} shade={0.21} />
    </svg>
  )
}

function Metrics({ counts, points, onFilter }: { counts: Counts; points: Point[]; onFilter: Filter }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
      {metrics.map(({ key, title, icon: Icon, status }) => {
        const current = value(counts, key)
        const delta = points.length > 1 ? current - value(points[0], key) : 0
        const good = key === "indexed" || key === "total" ? delta > 0 : delta < 0
        return (
          <Card key={key}>
            <CardContent>
              <button
                className="flex w-full flex-col gap-3 text-left"
                onClick={() => onFilter(status)}
                title={"Ver " + title.toLowerCase()}
              >
                <span className="flex items-center gap-2 font-medium text-muted-foreground max-sm:text-xs">
                  <span
                    className="flex size-8 shrink-0 items-center justify-center rounded-full max-sm:size-6"
                    style={{
                      color: color(key),
                      background: "color-mix(in srgb, " + color(key) + " 12%,transparent)",
                    }}
                  >
                    <Icon className="size-[18px] max-sm:size-4" strokeWidth={2.2} />
                  </span>
                  {title}
                </span>
                <span className="flex w-full items-end justify-between gap-3">
                  <span className="flex shrink-0 items-center gap-2 max-sm:flex-col max-sm:items-start max-sm:gap-1">
                    <span className="text-3xl font-semibold tracking-tight tabular-nums max-sm:text-2xl">
                      {num(current)}
                    </span>
                    {delta !== 0 && (
                      <Badge variant={good ? "success-light" : "destructive-light"} radius="full">
                        {delta > 0 ? <ArrowUpRight /> : <ArrowDownRight />}
                        <span className="sr-only">{delta > 0 ? "Aumento de " : "Descenso de "}</span>
                        {num(Math.abs(delta))}
                      </Badge>
                    )}
                  </span>
                  <Spark points={points} metric={key} />
                </span>
              </button>
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}

function Trend({ points }: { points: Point[] }) {
  const [active, setActive] = useState<number | null>(null)
  if (points.length < 2)
    return (
      <div className="flex h-56 flex-col items-center justify-center gap-3 text-center text-muted-foreground">
        <ChartNoAxesCombined className="size-8" />
        <p>La evolución aparecerá cuando haya registros de dos días distintos.</p>
      </div>
    )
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
        {metrics.slice(0, 2).map((m) => (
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

function Coverage({ counts, onFilter }: { counts: Counts; onFilter: Filter }) {
  const count = total(counts)
  const parts = metrics.slice(1).map((m) => ({ ...m, n: value(counts, m.key) }))
  const pct = (n: number) =>
    (count ? (n * 100) / count : 0).toLocaleString("es-EC", { maximumFractionDigits: 1 }) + "%"
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cobertura actual</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col items-center justify-center gap-4">
        <div className="relative size-40">
          <svg className="size-full -rotate-90" viewBox="0 0 120 120" aria-hidden="true">
            <circle r="50" cx="60" cy="60" fill="none" stroke="var(--muted)" strokeWidth="12" />
            {parts
              .filter((p) => p.n > 0)
              .map((p) => {
                const pos = (parts.slice(0, parts.indexOf(p)).reduce((sum, c) => sum + c.n, 0) * 100) / count
                const size = (p.n * 100) / count
                const gap = size === 100 ? 0 : Math.min(0.7, size / 2)
                return (
                  <circle
                    key={p.key}
                    r="50"
                    cx="60"
                    cy="60"
                    fill="none"
                    pathLength="100"
                    strokeWidth="12"
                    stroke={color(p.key)}
                    strokeDasharray={size - gap + " " + (100 - size + gap)}
                    strokeDashoffset={-pos - gap / 2}
                  />
                )
              })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-0.5">
            <span className="text-[26px] leading-tight font-semibold tracking-tight tabular-nums">
              {count ? pct(counts.indexed) : "—"}
            </span>
            <span className="text-xs text-muted-foreground">Indexadas</span>
          </div>
        </div>
        <div className="grid w-full gap-2">
          {parts.map((p) => (
            <button
              key={p.key}
              className="flex items-center gap-2 text-[13px] transition-colors hover:text-primary"
              onClick={() => onFilter(p.status)}
            >
              <span className="size-2.5 rounded-full" style={{ background: color(p.key) }} />
              {p.title}
              <span className="ml-auto font-semibold tabular-nums">{num(p.n)}</span>
              <span className="w-14 text-right text-muted-foreground tabular-nums">{pct(p.n)}</span>
            </button>
          ))}
        </div>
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
  const points = summary.series.filter((p) => daysApart(p.day, today) < Number(days))
  return (
    <>
      <Metrics counts={summary.counts} points={points} onFilter={onFilter} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,2.2fr)_minmax(280px,1fr)]">
        <Card>
          <CardHeader className="flex items-center justify-between gap-2">
            <CardTitle>Evolución del indexado</CardTitle>
            <Select value={days} onValueChange={setDays}>
              <SelectTrigger aria-label="Período" size="sm">
                <CalendarDays />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[7, 30, 90].map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    Últimos {n} días
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </CardHeader>
          <CardContent>
            <Trend key={days} points={points} />
          </CardContent>
        </Card>
        <Coverage counts={summary.counts} onFilter={onFilter} />
      </div>
    </>
  )
}
