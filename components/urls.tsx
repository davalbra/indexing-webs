"use client"

import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { useTable, type ColumnDef, type PaginationState } from "@tanstack/react-table"
import { ArrowUpNarrowWide, ChevronRight, Link2, ListFilter, RotateCw, TriangleAlert, X } from "lucide-react"
import { Badge } from "@/components/reui/badge"
import {
  DataGrid,
  dataGridFeatures,
  useDataGrid,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid"
import { DataGridTable } from "@/components/reui/data-grid/data-grid-table"
import { DataGridPagination } from "@/components/reui/data-grid/data-grid-pagination"
import { DataGridScrollArea } from "@/components/reui/data-grid/data-grid-scroll-area"
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { date, errorText, num, post } from "@/lib/client"
import {
  initialQuery,
  labels,
  type PageList,
  type PageQuery,
  type PageRow,
  type Status,
  type Summary,
} from "@/shared/model"

const variants = {
  indexed: "success-light",
  excluded: "destructive-light",
  pending: "warning-light",
  unknown: "secondary",
} as const
export function State({ status }: { status: Status }) {
  return (
    <Badge variant={variants[status]} size="lg" radius="full">
      <span className="size-1.5 rounded-full bg-current" />
      {labels[status]}
    </Badge>
  )
}

function Coverage({ page, compact = false }: { page: PageRow; compact?: boolean }) {
  const result = page.error || page.coverage || (page.status === "pending" ? "Sin revisar" : "Sin datos")
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground" title={result}>
      {page.error && (
        <TriangleAlert className="size-4 shrink-0 text-destructive" aria-label="Error al consultar" />
      )}
      <span className={compact ? "line-clamp-3 text-xs wrap-anywhere" : "truncate"}>{result}</span>
    </span>
  )
}

function BingResult({ page, compact = false }: { page: PageRow; compact?: boolean }) {
  const bing = page.bing
  const position = bing?.performance?.position
  const result = bing?.detail?.coverageState ?? (bing ? "Pendiente" : "Fuera del prefijo")
  return (
    <div
      className={compact ? "text-xs text-muted-foreground" : "flex flex-wrap items-center gap-x-2 gap-y-0.5"}
    >
      {compact && "Bing · "}
      {bing?.error && (
        <TriangleAlert className="mr-1 inline size-3.5 text-destructive" aria-label="Error de Bing" />
      )}
      <span title={bing?.error || date(bing?.detail?.lastCrawlTime ?? null)}>{result}</span>
      {position != null && (
        <span
          className="text-xs text-muted-foreground tabular-nums"
          title={"Posición media en Bing · " + bing?.performance?.date}
        >
          {compact && " · "}Pos. {num(position)}
        </span>
      )}
    </div>
  )
}

function YandexResult({ page, compact = false }: { page: PageRow; compact?: boolean }) {
  const item = page.yandex
  const result = item ? labels[item.status] : "Fuera del sitio"
  return (
    <div
      className={compact ? "text-xs text-muted-foreground" : "flex items-center gap-1"}
      title={item?.error || item?.detail?.coverageState}
    >
      {compact && "Yandex · "}
      {item?.error && (
        <TriangleAlert
          className="mr-1 inline size-3.5 text-warning-foreground"
          aria-label="Informe parcial de Yandex"
        />
      )}
      {compact || !item ? result : <State status={item.status} />}
    </div>
  )
}

function PageUrl({ page }: { page: PageRow }) {
  const { props, table } = useDataGrid<PageRow>()
  const compact = !table.getColumn("coverage")?.getIsVisible()
  const { host, pathname, search } = new URL(page.url)
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-2 rounded-sm text-left font-medium transition-colors hover:text-primary"
        title={page.url}
        aria-label={`Ver detalle de ${page.url}`}
        onClick={(event) => {
          event.stopPropagation()
          props.onRowClick?.(page)
        }}
      >
        {!compact && <Link2 className="size-4 shrink-0 text-muted-foreground" />}
        {/* Recorta el inicio y conserva el orden de los caracteres de la URL. */}
        <span className="min-w-0 truncate" dir="rtl">
          <bdi dir="ltr">
            {(!compact || pathname === "/") && <span className="text-muted-foreground">{host}</span>}
            {pathname}
            {search}
          </bdi>
        </span>
      </button>
      {compact && <Coverage page={page} compact />}
      {table.getAllLeafColumns().some((c) => c.id === "bing" && !c.getIsVisible()) && (
        <BingResult page={page} compact />
      )}
      {table.getAllLeafColumns().some((c) => c.id === "yandex" && !c.getIsVisible()) && (
        <YandexResult page={page} compact />
      )}
    </div>
  )
}

function pageColumns(bing: boolean, yandex: boolean) {
  const compare = bing || yandex
  const cols: ColumnDef<DataGridFeatures, PageRow>[] = [
    {
      accessorKey: "url",
      header: "URL",
      size: 120,
      meta: { fillWidth: true, skeleton: <Skeleton className="h-4 w-52 max-w-full" /> },
      cell: ({ row }) => <PageUrl page={row.original} />,
    },
    {
      accessorKey: "status",
      header: compare ? "Google" : "Estado",
      size: 136,
      meta: { skeleton: <Skeleton className="h-5 w-20" /> },
      cell: ({ row }) => <State status={row.original.status} />,
    },
    {
      accessorKey: "coverage",
      header: "Resultado de Google",
      size: compare ? 216 : 300,
      meta: { skeleton: <Skeleton className="h-4 w-32" /> },
      cell: ({ row }) => <Coverage page={row.original} />,
    },
    {
      accessorKey: "lastCrawl",
      header: compare ? "Rastreo de Google" : "Último rastreo",
      size: compare ? 158 : 144,
      meta: { skeleton: <Skeleton className="h-4 w-24" /> },
      cell: ({ row }) => (
        <span className="text-muted-foreground tabular-nums" title={date(row.original.lastCrawl)}>
          {date(row.original.lastCrawl, false)}
        </span>
      ),
    },
    {
      id: "details",
      header: "",
      size: 45,
      cell: () => <ChevronRight className="size-4 text-muted-foreground" />,
    },
  ]

  if (yandex)
    cols.splice(2, 0, {
      accessorKey: "yandex",
      header: "Yandex",
      size: 150,
      meta: { skeleton: <Skeleton className="h-5 w-20" /> },
      cell: ({ row }) => <YandexResult page={row.original} />,
    })
  if (bing)
    cols.splice(2, 0, {
      accessorKey: "bing",
      header: "Bing",
      size: 178,
      meta: { skeleton: <Skeleton className="h-4 w-24" /> },
      cell: ({ row }) => <BingResult page={row.original} />,
    })
  return cols
}

const filters: Record<PageQuery["status"], string> = {
  all: "Todos los estados",
  indexed: "Indexadas",
  excluded: "Sin indexar",
  unconfirmed: "Por revisar",
  pending: "Pendientes",
  unknown: "Sin veredicto",
  errors: "Error de consulta",
}

const i18n = {
  labels: {
    rowsPerPage: "Filas por página",
    previousPage: "Página anterior",
    nextPage: "Página siguiente",
    goToPage: (n: number) => "Ir a página " + n,
    loading: "Cargando…",
    empty: "Sin resultados",
    paginationInfo: ({ from, to, count }: { from: number; to: number; count: number }) =>
      num(from) + " – " + num(to) + " de " + num(count),
  },
}

function subscribeViewport(onChange: () => void) {
  window.addEventListener("resize", onChange)
  return () => window.removeEventListener("resize", onChange)
}
const viewport = () => window.innerWidth

export function Urls({
  summary,
  initialFilter,
  initialCoverage,
  initialPages,
  busy,
  openPage,
  add,
}: {
  summary: Summary
  initialFilter: PageQuery["status"]
  initialCoverage?: string
  initialPages?: PageList
  busy?: boolean
  openPage: (id: number) => void
  add: () => void
}) {
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: initialQuery.limit,
  })
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState(initialFilter)
  const [coverage, setCoverage] = useState(initialCoverage)
  const [ranked, setRanked] = useState(false)
  const linked = !!summary.bing.site
  const yandex = !!summary.yandex.site
  const [yandexFilter, setYandexFilter] = useState<PageQuery["yandexStatus"]>()

  const query = useMemo(
    () => ({
      search: search.trim(),
      status: filter,
      order: linked && ranked ? ("position" as const) : undefined,
      yandexStatus: yandex ? yandexFilter : undefined,
      ...(coverage ? { coverage } : {}),
      offset: pagination.pageIndex * pagination.pageSize,
      limit: pagination.pageSize,
    }),
    [search, filter, coverage, pagination, linked, ranked, yandex, yandexFilter],
  )
  const [response, setResponse] = useState<
    | {
        query: PageQuery
        summary: Summary
        list?: PageList
        error?: string
      }
    | undefined
  >(() =>
    initialPages && initialFilter === "all" && !initialCoverage
      ? { query, summary, list: initialPages }
      : undefined,
  )
  const result = response?.query === query && response?.summary === summary ? response : undefined

  useEffect(() => {
    if (!summary.site || result) return
    const controller = new AbortController()
    const timer = setTimeout(
      () => {
        post<PageList>("pages", { ...query, siteId: summary.site?.id }, controller.signal)
          .then((list) => {
            if (controller.signal.aborted) return
            if (!list.rows.length && query.offset > 0) {
              setPagination({ pageIndex: 0, pageSize: query.limit })
              return
            }
            setResponse({ query, summary, list })
          })
          .catch((error) => {
            if (!controller.signal.aborted) setResponse({ query, summary, error: errorText(error) })
          })
      },
      query.search ? 250 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [summary, query, result])

  // Al revisar el mismo conjunto conserva la tabla hasta recibir los datos actualizados.
  const list = response?.query === query ? response.list : undefined
  const active = !!search || filter !== "all" || !!coverage || ranked || !!yandexFilter
  const reset = () => setPagination((p) => ({ ...p, pageIndex: 0 }))
  const clear = () => {
    setFilter("all")
    setSearch("")
    setCoverage(undefined)
    setRanked(false)
    setYandexFilter(undefined)
    reset()
  }
  const count = list?.count ?? response?.list?.count ?? 0
  const width = useSyncExternalStore(subscribeViewport, viewport, () => 1344)
  const mobile = width < 650
  const desktop = width >= (linked && yandex ? 1120 : 940)
  const showYandex = width >= (linked ? 800 : 650)
  const columns = useMemo(() => pageColumns(linked, yandex), [linked, yandex])
  const columnVisibility = useMemo(
    () => ({
      coverage: desktop,
      lastCrawl: desktop || (!linked && !yandex && !mobile),
      bing: !mobile,
      yandex: showYandex,
      details: !mobile,
    }),
    [desktop, linked, yandex, mobile, showYandex],
  )
  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: list?.rows ?? [],
    // ReUI usa la medición de columnas para fillWidth, sin ajuste manual.
    enableColumnResizing: false,
    manualPagination: true,
    rowCount: count,
    getRowId: (row: PageRow) => String(row.id),
    state: { pagination, columnVisibility },
    onPaginationChange: setPagination,
  })
  return (
    <DataGrid
      table={table}
      recordCount={count}
      isLoading={!list && !result?.error}
      i18n={i18n}
      onRowClick={(row) => openPage(row.id)}
      tableLayout={{ headerBackground: true, columnsResizable: true }}
      emptyMessage={
        <div className="flex flex-col items-center gap-3 py-6">
          <p>
            {result?.error ||
              (active ? "No hay URLs con estos filtros." : "Todavía no monitoreas ninguna URL.")}
          </p>
          {result?.error ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setResponse(undefined)
              }}
            >
              <RotateCw />
              Reintentar
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={active ? clear : add} disabled={!active && busy}>
              {active ? "Limpiar filtros" : "Añadir URLs"}
            </Button>
          )}
        </div>
      }
    >
      <Card className="min-w-0">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            URLs monitoreadas{" "}
            <Badge variant="secondary" radius="full">
              {num(count)}
            </Badge>
          </CardTitle>
          <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
            <Input
              className="w-56 max-sm:w-full"
              type="search"
              placeholder="Buscar URL…"
              value={search}
              aria-label="Buscar URL"
              onChange={(event) => {
                setSearch(event.target.value)
                reset()
              }}
            />
            <Select
              value={filter}
              onValueChange={(s) => {
                setFilter(s as PageQuery["status"])
                setCoverage(undefined)
                reset()
              }}
            >
              <SelectTrigger
                className="max-sm:flex-1"
                aria-label={linked || yandex ? "Filtrar por estado de Google" : "Filtrar por estado"}
              >
                <ListFilter />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(filters).map(([id, label]) => (
                  <SelectItem value={id} key={id}>
                    {yandex && "Google · "}
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {yandex && (
              <Select
                value={yandexFilter ?? "all"}
                onValueChange={(v) => {
                  setYandexFilter(v === "all" ? undefined : (v as PageQuery["yandexStatus"]))
                  reset()
                }}
              >
                <SelectTrigger className="max-sm:flex-1" aria-label="Filtrar por estado de Yandex">
                  <ListFilter />
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Yandex · Todos los estados</SelectItem>
                  {(["indexed", "excluded", "unknown", "pending"] as const).map((status) => (
                    <SelectItem key={status} value={status}>
                      Yandex · {filters[status]}
                    </SelectItem>
                  ))}
                  <SelectItem value="outside">Yandex · Fuera del sitio</SelectItem>
                </SelectContent>
              </Select>
            )}
            {linked && (
              <Button
                size="sm"
                variant={ranked ? "secondary" : "outline"}
                aria-pressed={ranked}
                title="Ordenar primero las mejores posiciones medias de Bing"
                onClick={() => {
                  setRanked(!ranked)
                  reset()
                }}
              >
                <ArrowUpNarrowWide />
                Posición en Bing
              </Button>
            )}
            {active && (
              <Button variant="ghost" size="icon-sm" onClick={clear} aria-label="Limpiar filtros">
                <X />
              </Button>
            )}
          </div>
          {coverage && (
            <div className="w-full min-w-0">
              <Badge
                asChild
                variant="secondary"
                radius="full"
                className="h-auto max-w-full gap-2 px-3 py-1.5"
              >
                <button
                  type="button"
                  aria-label={`Quitar filtro de resultado de Google ${coverage}`}
                  onClick={() => {
                    setCoverage(undefined)
                    reset()
                  }}
                >
                  <span className="text-left whitespace-normal wrap-anywhere">{coverage}</span>
                  <X />
                </button>
              </Badge>
            </div>
          )}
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
