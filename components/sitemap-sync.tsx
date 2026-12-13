"use client"

import { useEffect, useState } from "react"
import { RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { date, errorText, num, post } from "@/lib/client"
import type { Site } from "@/shared/model"
import type { SitemapSyncResult, SitemapSyncStatus } from "@/shared/sitemap-sync"

type Props = {
  site: Site
  busy: boolean
  perform: (work: () => Promise<void>) => Promise<void>
  refresh: () => Promise<void>
}

export function SitemapSyncSettings({ site, busy, perform, refresh }: Props) {
  const siteId = site.id
  const [status, setStatus] = useState<SitemapSyncStatus | null>()
  const [error, setError] = useState("")
  const [loading, setLoading] = useState<"enable" | "check" | "disable">()
  const [retry, setRetry] = useState(0)
  const active = status?.enabled
  const paused = active && !site.enabled

  useEffect(() => {
    const controller = new AbortController()
    post<SitemapSyncResult>("sitemap-status", { siteId }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setStatus(result.status)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorText(reason))
      })
    return () => controller.abort()
  }, [siteId, retry])

  function change(action: "enable" | "check" | "disable", url?: FormDataEntryValue | null) {
    void perform(async () => {
      setLoading(action)
      setError("")
      try {
        const result = await post<SitemapSyncResult>("sitemap-" + action, { siteId, url })
        setStatus(result.status)
        if (action === "disable") {
          toast.success("Sincronización desactivada. Se conservan las URLs del monitor.")
        } else {
          toast.success("Sitemap sincronizado")
        }
      } catch (reason) {
        setError(errorText(reason))
        setRetry((n) => n + 1)
        return
      } finally {
        setLoading(undefined)
      }
      await refresh()
    })
  }

  return (
    <Card id="sitemap-settings" className="min-w-0 scroll-mt-6 md:col-span-2">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          Sincronización del sitemap
          {status !== undefined && (
            <Badge
              radius="full"
              variant={
                !active ? "secondary" : paused || status?.lastError ? "warning-light" : "success-light"
              }
            >
              {!active ? "Desactivada" : paused ? "En pausa" : status?.lastError ? "Con errores" : "Diaria"}
            </Badge>
          )}
        </CardTitle>
        <CardDescription>
          Al activar la sincronización, Indexa importa las URLs del sitemap. Después añade solo las nuevas
          cada día. Conserva las que desaparecen del sitemap y deja fuera las que quites del monitor.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        {status === undefined ? (
          error ? (
            <Button
              type="button"
              variant="outline"
              className="w-fit"
              onClick={() => {
                setError("")
                setRetry((n) => n + 1)
              }}
            >
              Reintentar carga
            </Button>
          ) : (
            <div role="status" className="grid gap-2">
              <span className="sr-only">Cargando sitemap…</span>
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-8 w-full" />
            </div>
          )
        ) : active ? (
          <p className="font-medium wrap-anywhere">{status?.url}</p>
        ) : (
          <form
            className="flex min-w-0 flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              change("enable", new FormData(event.currentTarget).get("url"))
            }}
          >
            <label className="grid min-w-0 flex-1 basis-72 gap-2 font-medium">
              URL del sitemap
              <Input
                name="url"
                type="url"
                required
                maxLength={2048}
                placeholder="https://ejemplo.com/sitemap.xml"
                defaultValue={status?.url}
                disabled={busy}
              />
            </label>
            <Button type="submit" disabled={busy}>
              {loading === "enable" ? <Spinner aria-label="Sincronizando" /> : <RefreshCw aria-hidden />}
              Activar y sincronizar
            </Button>
          </form>
        )}
        {paused && <p>Reanuda la revisión automática de la propiedad para volver a sincronizar a diario.</p>}
        {status?.syncedAt && (
          <div role="status" aria-label="Resultado de la sincronización" className="grid gap-1 tabular-nums">
            <p>Última sincronización · {date(status.syncedAt)}</p>
            <p className="text-muted-foreground">
              URLs encontradas · {num(status.found)} · Añadidas · {num(status.added)} · Rechazadas ·{" "}
              {num(status.rejected)}
            </p>
          </div>
        )}
        {(error || status?.lastError) && (
          <p role="alert" className="text-destructive-foreground">
            {status?.lastError && <>Último intento · {date(status.attemptedAt)}. </>}
            {error || status?.lastError}
          </p>
        )}
        {active && (
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy} onClick={() => change("check")}>
              {loading === "check" ? <Spinner aria-label="Sincronizando" /> : <RefreshCw aria-hidden />}
              {status?.lastError || error ? "Reintentar sincronización" : "Sincronizar ahora"}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => change("disable")}>
              {loading === "disable" && <Spinner aria-label="Desactivando" />}
              Desactivar sincronización
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
