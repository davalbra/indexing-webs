"use client"

import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { useTable, type ColumnDef, type PaginationState } from "@tanstack/react-table"
import { ChevronRight, Link2, ListFilter, RotateCw, TriangleAlert, X } from "lucide-react"
import { Badge } from "@/components/reui/badge"
import { DataGrid, dataGridFeatures, type DataGridFeatures } from "@/components/reui/data-grid/data-grid"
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

const columns: ColumnDef<DataGridFeatures, PageRow>[] = [
  {
    accessorKey: "url",
    header: "URL",
    minSize: 135,
    meta: { autoSize: true, skeleton: <Skeleton className="h-4 w-52" /> },
    cell: ({ row }) => (
      <button
        className="flex w-full min-w-0 items-center gap-2 text-left font-medium transition-colors hover:text-primary"
        title={row.original.url}
      >
        <Link2 className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{row.original.url.replace(/^https?:\/\//, "")}</span>
      </button>
    ),
  },
  {
    accessorKey: "status",
    header: "Estado",
    size: 128,
    meta: { skeleton: <Skeleton className="h-5 w-20" /> },
    cell: ({ row }) => <State status={row.original.status} />,
  },
  {
    accessorKey: "coverage",
    header: "Resultado de Google",
    size: 260,
    meta: { skeleton: <Skeleton className="h-4 w-32" /> },
    cell: ({ row: { original: p } }) => (
      <span
        className="flex min-w-0 items-center gap-1.5 text-muted-foreground"
        title={p.error || p.coverage || ""}
      >
        {p.error && (
          <TriangleAlert className="size-4 shrink-0 text-destructive" aria-label="Error al consultar" />
        )}
        <span className="truncate">
          {p.error || p.coverage || (p.status === "pending" ? "Sin revisar" : "Sin datos")}
        </span>
      </span>
    ),
  },
  {
    accessorKey: "lastCrawl",
    header: "Último rastreo",
    size: 165,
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
function viewport() {
  return window.innerWidth < 650 ? "mobile" : window.innerWidth < 940 ? "tablet" : "desktop"
}

export function Urls({
  summary,
  initialFilter,
  openPage,
  add,
}: {
  summary: Summary
  initialFilter: PageQuery["status"]
  openPage: (id: number) => void
  add: () => void
}) {
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize: 10 })
  const [search, setSearch] = useState("")
  const [filter, setFilter] = useState(initialFilter)
  const [retry, setRetry] = useState(0)
  const query = useMemo(
    () => ({
      search: search.trim(),
      status: filter,
      offset: pagination.pageIndex * pagination.pageSize,
      limit: pagination.pageSize,
    }),
    [search, filter, pagination],
  )
  const [response, setResponse] = useState<{
    query: PageQuery
    summary: Summary
    list?: PageList
    error?: string
  }>()

  useEffect(() => {
    if (!summary.site) return
    let ignore = false
    const timer = setTimeout(
      () => {
        post<PageList>("pages", { ...query, siteId: summary.site?.id })
          .then((list) => {
            if (ignore) return
            if (!list.rows.length && query.offset > 0) {
              setPagination({ pageIndex: 0, pageSize: query.limit })
              return
            }
            setResponse({ query, summary, list })
          })
          .catch((error) => {
            if (!ignore) setResponse({ query, summary, error: errorText(error) })
          })
      },
      query.search ? 250 : 0,
    )
    return () => {
      ignore = true
      clearTimeout(timer)
    }
  }, [summary, query, retry])

  const result = response?.query === query && response?.summary === summary ? response : undefined
  const list = result?.list
  const active = !!search || filter !== "all"
  const reset = () => setPagination((p) => ({ ...p, pageIndex: 0 }))
  const clear = () => {
    setFilter("all")
    setSearch("")
    reset()
  }
  const count = list?.count ?? response?.list?.count ?? 0
  const layout = useSyncExternalStore(subscribeViewport, viewport, () => "desktop")
  const columnVisibility = useMemo(
    () => ({ coverage: layout === "desktop", lastCrawl: layout !== "mobile", details: layout !== "mobile" }),
    [layout],
  )
  const table = useTable({
    features: dataGridFeatures,
    columns,
    data: list?.rows ?? [],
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
      tableLayout={{ headerBackground: true }}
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
                setRetry((v) => v + 1)
              }}
            >
              <RotateCw />
              Reintentar
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={active ? clear : add}>
              {active ? "Limpiar filtros" : "Añadir URLs"}
            </Button>
          )}
        </div>
      }
    >
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            URLs monitoreadas{" "}
            <Badge variant="secondary" radius="full">
              {num(count)}
            </Badge>
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
            <Input
              className="w-56 max-sm:w-32 max-sm:flex-1"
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
                reset()
              }}
            >
              <SelectTrigger aria-label="Filtrar por estado">
                <ListFilter />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(filters).map(([id, label]) => (
                  <SelectItem value={id} key={id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {active && (
              <Button variant="ghost" size="icon-sm" onClick={clear} aria-label="Limpiar filtros">
                <X />
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="border-t p-0">
          <DataGridScrollArea>
            <DataGridTable />
          </DataGridScrollArea>
        </CardContent>
        <CardFooter>
          <DataGridPagination sizes={[10, 25, 50]} />
        </CardFooter>
      </Card>
    </DataGrid>
  )
}
