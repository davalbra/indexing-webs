import { useEffect, useId, useState } from "react"
import { Bell, Check, CheckCheck, ChevronLeft, ChevronRight } from "lucide-react"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Spinner } from "@/components/ui/spinner"
import { date, errorText, num, post } from "@/lib/client"
import { alertsPerPage, type AlertKey, type AlertList } from "@/shared/alerts"
import type { Site } from "@/shared/model"

type Props = {
  site: Site
  busy: boolean
  perform: (work: () => Promise<void>) => Promise<void>
  refresh: () => Promise<void>
  open: (pageId: number) => void
}

export function Alerts({ site, busy, perform, refresh, open }: Props) {
  const filterId = useId()
  const [query, setQuery] = useState({ offset: 0, unread: false })
  const [response, setResponse] = useState<{
    site: Site
    query: typeof query
    list?: AlertList
    error?: string
  }>()
  const { offset, unread } = query
  const current = response?.site.id === site.id && response.query === query ? response : undefined
  const loading = current?.site !== site
  const list = current?.list
  const pending = list?.rows.filter((row) => row.unread) ?? []

  useEffect(() => {
    const controller = new AbortController()
    post<AlertList>("alerts", { siteId: site.id, ...query }, controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return
        if (!list.rows.length && query.offset > 0) {
          setQuery({ ...query, offset: 0 })
          return
        }
        setResponse({ site, query, list })
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResponse({ site, query, error: errorText(error) })
      })
    return () => controller.abort()
  }, [site, query])

  function markRead(rows: AlertKey[]) {
    void perform(async () => {
      const items = rows.map(({ engine, id }) => ({ engine, id }))
      await post("alerts-read", { siteId: site.id, items })
      await refresh()
    })
  }

  return (
    <Card className="min-w-0">
      <CardHeader className="gap-3">
        <div className="grid gap-1">
          <CardTitle>Pérdidas de indexación</CardTitle>
          <CardDescription>
            Recibes una alerta cuando Google o Yandex confirman que una URL salió de su índice. Los errores y
            las revisiones sin veredicto no generan alertas.
          </CardDescription>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Checkbox
              id={filterId}
              checked={unread}
              onCheckedChange={(value) => setQuery({ offset: 0, unread: value === true })}
            />
            <label htmlFor={filterId} className="cursor-pointer">
              Solo no leídas
            </label>
          </div>
          {pending.length > 1 && (
            <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => markRead(pending)}>
              <CheckCheck />
              Marcar visibles como leídas
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent aria-busy={loading}>
        {loading && !list ? (
          <div className="flex justify-center py-10">
            <Spinner aria-label="Cargando alertas" />
          </div>
        ) : current?.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              {current.error}
              <Button size="sm" variant="outline" onClick={() => setQuery({ ...query })}>
                Reintentar
              </Button>
            </AlertDescription>
          </Alert>
        ) : !list?.rows.length ? (
          <div role="status" className="flex flex-col items-center gap-3 py-10 text-center">
            <Bell className="size-5 text-muted-foreground" />
            {unread ? "No tienes alertas sin leer." : "No se han detectado pérdidas de indexación."}
          </div>
        ) : (
          <ul className="divide-y border-t">
            {list.rows.map((row) => (
              <li
                key={row.engine + row.id}
                className="flex flex-wrap items-center justify-between gap-3 py-4"
              >
                <div className="grid min-w-0 flex-1 basis-72 gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{row.engine === "google" ? "Google" : "Yandex"}</span>
                    <time className="text-xs text-muted-foreground" dateTime={row.date}>
                      {date(row.date)}
                    </time>
                    {row.unread && <Badge variant="info-light">Sin leer</Badge>}
                  </div>
                  <button
                    type="button"
                    aria-label={`Ver detalle de ${row.url}`}
                    onClick={() => open(row.pageId)}
                    className="flex min-w-0 items-center gap-1 rounded-sm text-left font-medium transition-colors hover:text-primary"
                    title={row.url}
                  >
                    <span className="min-w-0 truncate" dir="rtl">
                      <bdi dir="ltr">{row.url}</bdi>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                  {row.coverage && (
                    <p className="text-xs wrap-anywhere text-muted-foreground">{row.coverage}</p>
                  )}
                  {row.recoveredAt ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="success-light">Volvió al índice</Badge>
                      <time className="text-xs text-muted-foreground" dateTime={row.recoveredAt}>
                        {date(row.recoveredAt)}
                      </time>
                    </div>
                  ) : (
                    <Badge variant="warning-light">Sin recuperación confirmada</Badge>
                  )}
                </div>
                {row.unread ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || loading}
                    onClick={() => markRead([row])}
                  >
                    <Check /> Marcar como leída
                  </Button>
                ) : (
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Check className="size-4" /> Leída
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      {list && list.count > alertsPerPage && (
        <CardFooter className="flex-wrap justify-between gap-3">
          <span role="status" className="text-xs text-muted-foreground">
            {num(offset + 1)} – {num(offset + list.rows.length)} de {num(list.count)}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={offset === 0 || loading}
              onClick={() => setQuery({ unread, offset: offset - alertsPerPage })}
            >
              <ChevronLeft /> Anterior
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={offset + alertsPerPage >= list.count || loading}
              onClick={() => setQuery({ unread, offset: offset + alertsPerPage })}
            >
              Siguiente <ChevronRight />
            </Button>
          </div>
        </CardFooter>
      )}
    </Card>
  )
}
