"use client"

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { useTable, type ColumnDef } from "@tanstack/react-table"
import { ArrowLeft, ArrowRight, ArrowUpDown, ChartNoAxesCombined, RotateCw } from "lucide-react"
import { DataGrid, dataGridFeatures, type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { date, errorText, num, post } from "@/lib/client"
import type { Site } from "@/shared/model"
import {
  analyticsLimit,
  type Metrics,
  type PerformanceReport,
  type PerformanceRow,
  type SearchPeriod,
} from "@/shared/performance"

type Metric = keyof Metrics
const metrics = ["clicks", "impressions", "ctr", "position"] as const
const names = { clicks: "Clics", impressions: "Impresiones", ctr: "CTR", position: "Posición media" }
const decimal = new Intl.NumberFormat("es-EC", { maximumFractionDigits: 2 })
const percent = new Intl.NumberFormat("es-EC", { style: "percent", maximumFractionDigits: 2 })
const display = (metric: Metric, value: number | null) =>
  value == null ? "—" : (metric === "ctr" ? percent : decimal).format(value)
const period = ({ startDate, endDate }: SearchPeriod) =>
  date(startDate + "T12:00:00Z", false) + " – " + date(endDate + "T12:00:00Z", false)

function change(metric: Metric, value: number | null, prior: number | null) {
  if (value === null || prior === null) return "—"
  const difference = (value - prior) * (metric === "ctr" ? 100 : 1)
  const amount = decimal.format(Math.abs(difference))
  if (amount === "0") return "="
  if (metric === "position") return (difference < 0 ? "Sube " : "Baja ") + amount
  return (difference > 0 ? "+" : "−") + amount + (metric === "ctr" ? " pp" : "")
}

function Summary({ report }: { report: PerformanceReport }) {
  const { current, previous } = report
  return (
    <CardContent className="grid gap-3">
      <p role="status" className="flex flex-wrap gap-x-2 text-sm">
        <span className="font-medium">{period(current)}</span>
        <span className="text-muted-foreground">frente a {period(previous)} · Hora del Pacífico</span>
      </p>
      {!current.total && <p>Google no registró datos para este periodo.</p>}
      {(current.total || previous.total) && (
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {metrics.map((metric) => {
            const value = current.total?.[metric] ?? null
            const prior = previous.total?.[metric] ?? null
            return (
              <div className="grid gap-1 tabular-nums wrap-anywhere" key={metric}>
                <dt className="text-muted-foreground">{names[metric]}</dt>
                <dd className="text-xl font-semibold tracking-tight sm:text-2xl">{display(metric, value)}</dd>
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
        (pp). La posición media mejora al acercarse a 1. El guion indica que falta el dato.
      </p>
    </CardContent>
  )
}

function Value({ row, metric }: { row: PerformanceRow; metric: Metric }) {
  const value = row.current[metric]
  const prior = row.previous?.[metric] ?? null
  return (
    <span className="grid gap-0.5 tabular-nums wrap-anywhere" title={"Antes " + display(metric, prior)}>
      {display(metric, value)}
      <span className="text-xs text-muted-foreground">
        <span className="sr-only">Cambio </span>
        {change(metric, value, prior)}
      </span>
    </span>
  )
}

function subscribe(onChange: () => void) {
  const query = window.matchMedia("(max-width: 799px)")
  query.addEventListener("change", onChange)
  return () => query.removeEventListener("change", onChange)
}
const compact = () => window.matchMedia("(max-width: 799px)").matches
const i18n = {
  labels: {
    rowsPerPage: "Filas por página",
    previousPage: "Página anterior",
    nextPage: "Página siguiente",
    goToPage: (n: number) => "Ir a página " + n,
    paginationInfo: ({ from, to, count }: { from: number; to: number; count: number }) =>
      num(from) + " – " + num(to) + " de " + num(count),
  },
}

function Breakdown({
  report,
  disabled,
  openPage,
}: {
  report: PerformanceReport
  disabled: boolean
  openPage: (page: string) => void
}) {
  const [pages, setPages] = useState(false)
  const [search, setSearch] = useState("")
  const [opportunities, setOpportunities] = useState(false)
  const [order, setOrder] = useState<Metric>("impressions")
  const [requested, setPagination] = useState({ pageIndex: 0, pageSize: 10 })
  const reset = () => setPagination((p) => ({ ...p, pageIndex: 0 }))
  const mobile = useSyncExternalStore(subscribe, compact, () => false)
  const rows = pages ? report.pages : report.queries
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return rows
      .filter(
        ({ key, current }) => (!opportunities || current.clicks === 0) && key.toLowerCase().includes(term),
      )
      .sort(({ current: a }, { current: b }) =>
        order === "position"
          ? (a.position ?? Number.MAX_VALUE) - (b.position ?? Number.MAX_VALUE)
          : b[order] - a[order],
      )
  }, [rows, search, opportunities, order])
  const columns: ColumnDef<DataGridFeatures, PerformanceRow>[] = [
    {
      accessorKey: "key",
      size: 190,
      meta: { fillWidth: true },
      header: pages ? "Página" : "Consulta",
      cell: ({ row: { original: row } }) => (
        <div className="grid justify-items-start gap-2 whitespace-normal wrap-anywhere">
          <bdi className="font-medium">{row.key}</bdi>
          {pages && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-label={"Ver consultas de " + row.key}
              onClick={() => openPage(row.key)}
            >
              Ver consultas <ArrowRight aria-hidden />
            </Button>
          )}
          {mobile && (
            <dl className="grid w-full grid-cols-2 gap-2 sm:grid-cols-4">
              {metrics.map((metric) => (
                <div key={metric}>
                  <dt className="text-xs text-muted-foreground">{names[metric]}</dt>
                  <dd>
                    <Value row={row} metric={metric} />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      ),
    },
  ]
  if (!mobile)
    for (const metric of metrics) {
      columns.push({
        id: metric,
        header: names[metric],
        size: metric === "position" ? 150 : 130,
        cell: ({ row }) => <Value row={row.original} metric={metric} />,
      })
    }
  // Al actualizar puede haber menos filas que en el informe anterior.
  const lastPage = Math.max(0, Math.ceil(filtered.length / requested.pageSize) - 1)
  const pagination = { ...requested, pageIndex: Math.min(requested.pageIndex, lastPage) }
  const start = pagination.pageSize * pagination.pageIndex
  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: filtered.slice(start, start + pagination.pageSize),
    getRowId: (row: PerformanceRow) => "search-" + row.key,
    enableColumnResizing: false,
    manualPagination: true,
    rowCount: filtered.length,
    state: { pagination },
    onPaginationChange: setPagination,
  })

  return (
    <DataGrid
      table={table}
      recordCount={filtered.length}
      i18n={i18n}
      tableLayout={{ headerBackground: true, columnsResizable: true }}
      emptyMessage={
        search || opportunities
          ? "No hay resultados con estos filtros."
          : "Google no devolvió filas para este desglose."
      }
    >
      <Card className="min-w-0">
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {report.page ? (
              <CardTitle>Consultas de esta página</CardTitle>
            ) : (
              [false, true].map((isPage) => (
                <Button
                  type="button"
                  key={String(isPage)}
                  size="sm"
                  variant={isPage === pages ? "secondary" : "outline"}
                  aria-pressed={isPage === pages}
                  onClick={() => {
                    setPages(isPage)
                    setSearch("")
                    reset()
                  }}
                >
                  {isPage ? "Páginas" : "Consultas"}
                </Button>
              ))
            )}
            <Input
              type="search"
              className="min-w-0 flex-[1_1_13rem] sm:ms-auto sm:max-w-60"
              aria-label={pages ? "Buscar página" : "Buscar consulta"}
              placeholder={pages ? "Buscar página…" : "Buscar consulta…"}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                reset()
              }}
            />
            <Button
              type="button"
              size="sm"
              variant={opportunities ? "secondary" : "outline"}
              aria-pressed={opportunities}
              onClick={() => {
                setOpportunities(!opportunities)
                setOrder("impressions")
                reset()
              }}
            >
              Sin clics
            </Button>
            <Select
              value={order}
              onValueChange={(value) => {
                setOrder(value as Metric)
                reset()
              }}
            >
              <SelectTrigger size="sm" aria-label="Ordenar por">
                <ArrowUpDown aria-hidden />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {metrics.map((metric) => (
                  <SelectItem key={metric} value={metric}>
                    {names[metric]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <CardDescription>
            {opportunities
              ? "Oportunidades con impresiones y ningún clic."
              : "Cada fila muestra los valores actuales y su cambio frente al periodo anterior."}
          </CardDescription>
        </CardHeader>
        <CardContent className="border-t p-0">
          <DataGridScrollArea>
            <DataGridTable />
          </DataGridScrollArea>
        </CardContent>
        <CardFooter>
          <DataGridPagination
            sizes={[10, 25, 50]}
            moreLimit={mobile ? 3 : 5}
            className="min-w-0 [&>div]:max-w-full"
          />
        </CardFooter>
      </Card>
    </DataGrid>
  )
}

function PerformancePanel({ siteId, busy }: { siteId: number; busy: boolean }) {
  const [siteReport, setSiteReport] = useState<PerformanceReport>()
  const [detail, setDetail] = useState<PerformanceReport>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const request = useRef<AbortController | null>(null)
  const back = useRef<HTMLButtonElement>(null)
  const report = detail ?? siteReport
  const disabled = busy || loading
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (detail) back.current?.focus()
  }, [detail])

  async function load(page?: string) {
    if (busy || request.current) return
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setError("")
    try {
      const result = await post<PerformanceReport>("performance", { siteId, page }, controller.signal)
      if (!controller.signal.aborted) {
        if (page) setDetail(result)
        else setSiteReport(result)
      }
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorText(reason))
    } finally {
      request.current = null
      setLoading(false)
    }
  }

  return (
    <section className="grid min-w-0 gap-4" aria-label="Rendimiento en Google" aria-busy={loading}>
      <Card className="min-w-0">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid min-w-0 flex-1 basis-64 gap-1">
            <CardTitle className="flex items-center gap-2">
              <ChartNoAxesCombined aria-hidden className="size-4" /> Búsqueda web en Google
            </CardTitle>
            <CardDescription className="wrap-anywhere">
              {report?.page ??
                "Compara 28 días de datos definitivos de Search Console con los 28 anteriores."}
            </CardDescription>
          </div>
          {detail && (
            <Button
              type="button"
              ref={back}
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => {
                setDetail(undefined)
                setError("")
              }}
            >
              <ArrowLeft aria-hidden /> Volver a todas las páginas
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant={report ? "outline" : "default"}
            disabled={disabled}
            onClick={() => void load(report?.page ?? undefined)}
          >
            {loading ? <Spinner /> : report && <RotateCw aria-hidden />}
            <span aria-live="polite">
              {loading ? "Consultando…" : report ? "Actualizar" : "Consultar rendimiento"}
            </span>
          </Button>
        </CardHeader>
        {error && (
          <CardContent role="alert" className="text-warning-foreground">
            {error}
          </CardContent>
        )}
        {report && <Summary report={report} />}
      </Card>
      {siteReport && (
        <div className="min-w-0" hidden={!!detail}>
          <Breakdown report={siteReport} disabled={disabled} openPage={load} />
        </div>
      )}
      {detail && <Breakdown report={detail} disabled={disabled} openPage={load} />}
      {report && (
        <p className="text-xs text-muted-foreground">
          Google omite consultas anónimas y puede limitar los resultados. Indexa muestra hasta{" "}
          {num(analyticsLimit)} filas por desglose, priorizadas por Google según los clics. Los filtros solo
          afectan a estas filas. Los totales proceden de una consulta independiente.
        </p>
      )}
    </section>
  )
}

export function Performance({ site, busy }: { site: Site; busy: boolean }) {
  return <PerformancePanel key={site.id} siteId={site.id} busy={busy} />
}
