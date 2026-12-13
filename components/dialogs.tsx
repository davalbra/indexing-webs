"use client"
import { useEffect, useState, type ReactNode } from "react"
import { ChevronRight, ExternalLink, Globe2, RotateCw, Star, Trash2, TriangleAlert } from "lucide-react"
import { safeInspectionLink } from "@/shared/priorities"
import { Badge } from "@/components/reui/badge"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Button } from "@/components/ui/button"
import {
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { State } from "./urls"
import { YandexDetails } from "./yandex"
import { date, errorText, num, post } from "@/lib/client"
import { propertyType, siteName, type History, type Site, type Summary } from "@/shared/model"

import { GoogleMark } from "./google-mark"
import { Importer, type ImportProps } from "./importer"

export function Confirm({
  title,
  description,
  action,
  children,
  onConfirm,
}: {
  title: string
  description: string
  action: string
  children: ReactNode
  onConfirm: () => void
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancelar</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function Problem({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <Alert variant="destructive">
      <TriangleAlert />
      <AlertDescription>
        {message}
        {retry && (
          <Button size="sm" variant="outline" onClick={retry}>
            Reintentar
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

export function Connect({ siteId }: { siteId?: number }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function connect() {
    setBusy(true)
    try {
      const { url } = await post<{ url: string }>("connect", { siteId })
      window.location.assign(url)
    } catch (e) {
      setBusy(false)
      setError(errorText(e))
    }
  }
  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <GoogleMark />
          Conectar Google Search Console
        </DialogTitle>
        <DialogDescription>Usa tu cuenta autorizada para renovar el acceso.</DialogDescription>
      </DialogHeader>
      <>
        <p>
          Usa el correo autorizado para este panel. Google solicitará acceso a tu identidad y permiso de solo
          lectura en Search Console.
        </p>
        <p className="text-muted-foreground">
          El servidor guarda el token cifrado para las revisiones programadas. Puedes desconectarlo en
          Configuración.
        </p>
        {error && <Problem message={error} />}
        <DialogFooter>
          <Button disabled={busy} onClick={connect}>
            {busy && <Spinner />}Continuar con Google
          </Button>
        </DialogFooter>
      </>
    </DialogContent>
  )
}

type PropertyProps = {
  sites: Site[]
  select: (property: string) => Promise<void>
  connect: () => void
  disabled: boolean
}

export function PropertyList({ sites, select, connect, disabled }: PropertyProps) {
  const [items, setItems] = useState<string[]>()
  const [attempt, retry] = useState(0)
  const [error, setError] = useState("")
  const [pending, setPending] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    post<{ properties: string[] }>("properties", {}, controller.signal)
      .then((r) => {
        if (!controller.signal.aborted) setItems(r.properties)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorText(e))
      })
    return () => controller.abort()
  }, [attempt])

  if (error)
    return (
      <div className="grid gap-3">
        <Problem
          message={error}
          retry={() => {
            setError("")
            setItems(undefined)
            retry((n) => n + 1)
          }}
        />
        <Button className="justify-self-start" variant="outline" onClick={connect}>
          <GoogleMark />
          Renovar acceso a Google
        </Button>
      </div>
    )
  if (!items)
    return (
      <div className="grid gap-3" role="status">
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          Buscando propiedades en Google…
        </span>
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    )
  if (!items.length)
    return (
      <div className="grid justify-items-start gap-3">
        <p className="text-muted-foreground">Google no devolvió propiedades para esta cuenta.</p>
        <Button variant="outline" asChild>
          <a href="https://search.google.com/search-console" target="_blank" rel="noreferrer">
            Verificar una propiedad <ExternalLink />
          </a>
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setItems(undefined)
            retry((n) => n + 1)
          }}
        >
          Volver a buscar
        </Button>
      </div>
    )
  return (
    <div className="grid max-h-[55dvh] min-w-0 grid-cols-1 divide-y overflow-y-auto">
      {items.map((property) => {
        const monitored = sites.some((s) => s.property === property)
        return (
          <button
            type="button"
            key={property}
            className="flex min-w-0 items-center gap-3 py-3.5 text-left transition-colors hover:text-primary disabled:opacity-60"
            disabled={!!pending || disabled}
            onClick={async () => {
              setPending(property)
              try {
                await select(property)
              } catch (e) {
                setError(errorText(e))
              } finally {
                setPending("")
              }
            }}
          >
            <Globe2 className="size-5 shrink-0 text-muted-foreground" />
            <span className="grid min-w-0 flex-1">
              <span className="truncate font-medium" title={property}>
                {siteName(property)}
              </span>
              <span className="text-xs text-muted-foreground">{propertyType(property)}</span>
            </span>
            {monitored && (
              <Badge variant="secondary" radius="full">
                En seguimiento
              </Badge>
            )}
            {pending === property ? (
              <Spinner />
            ) : (
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            )}
          </button>
        )
      })}
    </div>
  )
}

export function Properties(props: PropertyProps) {
  return (
    <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Añadir propiedad</DialogTitle>
        <DialogDescription>Elige un dominio o prefijo de Search Console.</DialogDescription>
      </DialogHeader>
      <PropertyList {...props} />
    </DialogContent>
  )
}

export function AddUrls(props: Omit<ImportProps, "first">) {
  return (
    <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>Añadir URLs</DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {siteName(props.site.property)} · Elige las páginas que quieres monitorear.
        </DialogDescription>
      </DialogHeader>
      <Importer {...props} first={false} />
    </DialogContent>
  )
}

const meanings: Record<string, string> = {
  ALLOWED: "Permitido",
  DISALLOWED: "Bloqueado",
  INDEXING_ALLOWED: "Permitida",
  BLOCKED_BY_META_TAG: "Bloqueada por meta noindex",
  BLOCKED_BY_HTTP_HEADER: "Bloqueada por X-Robots-Tag",
  SUCCESSFUL: "Correcta",
  NOT_FOUND: "No encontrada (404)",
  SOFT_404: "Soft 404",
  SERVER_ERROR: "Error del servidor",
  MOBILE: "Móvil",
  DESKTOP: "Escritorio",
}

function BingDetails({ info, check, busy }: { info: History; check: () => void; busy: boolean }) {
  const { bing } = info.page
  const report = bing?.performance
  return (
    <section className="grid min-w-0 gap-3 rounded-lg border bg-muted/50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Microsoft Bing</h3>
        {bing && (
          <Button disabled={busy} variant="outline" size="sm" onClick={check}>
            <RotateCw />
            Revisar en Bing
          </Button>
        )}
      </div>
      {!bing ? (
        <p className="text-muted-foreground">URL fuera del prefijo vinculado en Bing.</p>
      ) : (
        <>
          {bing.error && <Problem message={bing.error} />}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge variant="secondary">{bing.detail?.coverageState || "Pendiente"}</Badge>
            {bing.detail?.httpStatus && <span>HTTP {bing.detail.httpStatus}</span>}
            {bing.checkedAt && (
              <span className="text-xs text-muted-foreground">Revisión del {date(bing.checkedAt)}</span>
            )}
          </div>
          {bing.detail && (
            <div className="grid gap-1 text-[13px] text-muted-foreground">
              <p>Último rastreo · {date(bing.detail.lastCrawlTime ?? null)}</p>
              <p>Descubrimiento · {date(bing.detail.discoveryTime ?? null)}</p>
              <p>El rastreo por sí solo no confirma la indexación.</p>
            </div>
          )}
          {report ? (
            <div className="grid gap-2 border-t pt-3">
              <dl className="flex flex-wrap gap-x-7 gap-y-2">
                {[
                  ["Posición media", report.position == null ? "—" : num(report.position)],
                  ["Impresiones", num(report.impressions)],
                  ["Clics", num(report.clicks)],
                ].map(([key, value]) => (
                  <div key={key}>
                    <dt className="text-xs text-muted-foreground">{key}</dt>
                    <dd className="font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <span className="text-xs text-muted-foreground">
                Informe de Bing del {date(report.date + "T12:00:00Z", false)}
              </span>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              Sin datos de posición. La revisión del sitio en el resumen actualiza el informe.
            </p>
          )}
          {info.bingEntries.length > 0 && (
            <details className="text-[13px]">
              <summary className="cursor-pointer font-medium">Historial de Bing</summary>
              <div className="mt-2 grid max-h-36 gap-2 overflow-y-auto text-muted-foreground">
                {info.bingEntries.map((entry, i) => (
                  <div key={i} className="flex justify-between gap-2">
                    <span>{date(entry.date)}</span>
                    <span>{entry.coverage}</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
    </section>
  )
}

export function Details({
  summary,
  id,
  check,
  checkBing,
  prioritize,
  remove,
  busy,
}: {
  summary: Summary
  id: number
  check: () => void
  checkBing: () => void
  prioritize: (enabled: boolean) => void
  remove: () => void
  busy: boolean
}) {
  const [info, setInfo] = useState<History>()
  const [error, setError] = useState("")
  const [attempt, retry] = useState(0)
  useEffect(() => {
    let ignore = false
    const data = post<History>("history", { siteId: summary.site!.id, pageId: id })
    data
      .then((r) => {
        if (!ignore) setInfo(r)
      })
      .catch((e) => {
        if (!ignore) setError(errorText(e))
      })
    return () => {
      ignore = true
    }
  }, [summary, id, attempt])
  const d = info?.detail
  const priority = summary.priorities.some((item) => item.pageId === id)
  const link = safeInspectionLink(d?.inspectionResultLink)
  const comparing = !!(summary.bing.site || summary.yandex.site)
  const fields = info && (
    <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 max-sm:grid-cols-1 max-sm:gap-y-1 max-sm:[&_dt]:mt-2 gap-y-2 border-y py-4 text-[13px]">
        {[
          ["Última revisión", date(info.page.checkedAt)],
          ["Último rastreo", date(info.page.lastCrawl)],
          ["Rastreador", d?.crawledAs],
          ["Robots.txt", d?.robotsTxtState],
          ["Indexación", d?.indexingState],
          ["Descarga", d?.pageFetchState],
          ["Canónica declarada", d?.userCanonical],
          ["Canónica de Google", d?.googleCanonical],
          ["Sitemaps", d?.sitemap?.join(", ")],
        ].map(([field, val]) => (
          <div key={field} className="contents">
            <dt className="text-muted-foreground">{field}</dt>
            <dd className="min-w-0 wrap-anywhere">{val ? meanings[val] || val : "Sin datos"}</dd>
          </div>
        ))}
      </dl>
    </>
  )
  return (
    <DialogContent className="max-h-[88dvh] grid-cols-1 overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Inspección de URL</DialogTitle>
        <DialogDescription className="break-all">
          {info?.page.url || "Historial de inspecciones de Google"}
        </DialogDescription>
      </DialogHeader>
      {error ? (
        <Problem
          message={error}
          retry={() => {
            setError("")
            retry((n) => n + 1)
          }}
        />
      ) : !info ? (
        <Skeleton className="h-60" />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            {comparing && <strong>Google</strong>}
            <State status={info.page.status} />
            {info.page.coverage}
          </div>
          {info.page.error && <Problem message={info.page.error} />}
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              aria-pressed={priority}
              onClick={() => prioritize(!priority)}
            >
              <Star className={priority ? "fill-current" : ""} />
              {priority ? "Quitar prioridad" : "Priorizar en Google"}
            </Button>
            {link && (
              <a
                className="flex items-center gap-1 text-primary hover:underline"
                target="_blank"
                rel="noreferrer"
                href={link}
              >
                Abrir en Search Console <ExternalLink className="size-4" />
              </a>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            La prioridad guarda esta URL en el resumen. Las solicitudes de indexación se hacen en Search
            Console.
          </p>
          {summary.bing.site && (
            <BingDetails info={info} busy={busy || !summary.bing.configured} check={checkBing} />
          )}
          {summary.yandex.site && <YandexDetails info={info} />}
          {comparing ? (
            <details className="grid min-w-0 gap-2">
              <summary className="cursor-pointer font-semibold">Detalles técnicos de Google</summary>
              {fields}
            </details>
          ) : (
            fields
          )}
          <div className="grid gap-2">
            <h3 className="font-semibold">
              {comparing ? "Últimas revisiones de Google" : "Últimas revisiones"}
            </h3>
            {!info.entries.length ? (
              <p className="text-muted-foreground">Sin revisiones todavía.</p>
            ) : (
              <div className="grid max-h-44 gap-3 overflow-y-auto">
                {info.entries.map((entry, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 text-xs">
                    <div className="grid gap-0.5">
                      <span>{date(entry.date)}</span>
                      <span className="text-muted-foreground">{entry.coverage}</span>
                    </div>
                    <State status={entry.status} />
                  </div>
                ))}
              </div>
            )}
          </div>
          <DialogFooter>
            <Confirm
              title="¿Quitar esta URL?"
              description="Se eliminarán la URL y su historial de todos los motores en Indexa. Los buscadores conservarán sus datos."
              action="Quitar URL"
              onConfirm={remove}
            >
              <Button variant="destructive" disabled={busy}>
                <Trash2 />
                Quitar URL
              </Button>
            </Confirm>
            <Button onClick={check} disabled={busy}>
              {busy ? <Spinner /> : <RotateCw />}
              {comparing ? "Revisar en Google" : "Revisar URL"}
            </Button>
          </DialogFooter>
        </>
      )}
    </DialogContent>
  )
}
