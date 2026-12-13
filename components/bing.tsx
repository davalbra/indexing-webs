"use client"

import { useEffect, useState } from "react"
import { ExternalLink, Link2, RefreshCw, Unlink } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { date, errorText, num, post } from "@/lib/client"
import { bingLimits, siteName, total, type BingChoice, type Summary } from "@/shared/model"
import { Confirm } from "./dialogs"

function MicrosoftMark() {
  return (
    <span aria-hidden="true" className="grid size-4 shrink-0 grid-cols-2 grid-rows-2 gap-px">
      <span className="bg-[#f25022]" />
      <span className="bg-[#7fba00]" />
      <span className="bg-[#00a4ef]" />
      <span className="bg-[#ffb900]" />
    </span>
  )
}

function ToolsLink() {
  return (
    <a
      href="https://www.bing.com/webmasters/"
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
    >
      Bing Webmaster Tools <ExternalLink className="size-3.5" />
    </a>
  )
}

type SettingsProps = {
  summary: Summary
  busy: boolean
  perform: (work: () => Promise<void>) => Promise<void>
  refresh: () => Promise<void>
}

export function BingSettings({ summary, busy, perform, refresh }: SettingsProps) {
  const { configured, site } = summary.bing
  const siteId = summary.site?.id
  const [properties, setProperties] = useState<BingChoice[]>()
  const [selected, setSelected] = useState("")
  const [error, setError] = useState("")
  const choice = properties?.find((item) => item.property === selected) ?? properties?.[0]
  const property = choice?.property
  useEffect(() => {
    if (!configured || site || !siteId || properties || error) return
    const controller = new AbortController()
    post<{ properties: BingChoice[] }>("bing-properties", { siteId }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setProperties(result.properties)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorText(reason))
      })
    return () => controller.abort()
  }, [configured, site, siteId, properties, error])

  function reset() {
    setError("")
    setSelected("")
    setProperties(undefined)
  }
  function change(action: "bing-link" | "bing-unlink") {
    void perform(async () => {
      await post(action, { siteId, property: action === "bing-link" ? property : undefined })
      await refresh()
      reset()
      toast.success(
        action === "bing-link"
          ? "Propiedad vinculada. Ya puedes revisar Bing desde el resumen."
          : "Propiedad desvinculada de Bing",
      )
    })
  }

  return (
    <Card className="min-w-0 md:col-span-2">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <MicrosoftMark /> Microsoft Bing
          <Badge radius="full" variant={configured ? "success-light" : "secondary"}>
            {configured ? "Clave configurada" : "Falta la clave"}
          </Badge>
        </CardTitle>
        <CardDescription>
          Consulta el rastreo y la posición media de las URLs que ya sigues en Google.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        {!siteId ? (
          <p>Elige primero una propiedad de Google en el resumen.</p>
        ) : !configured ? (
          <div className="grid gap-2 leading-relaxed text-muted-foreground">
            <p>
              Obtén tu clave en <ToolsLink /> desde <strong>Settings → API access → API Key</strong>.
            </p>
            <p>
              Define <code className="break-all">BING_WEBMASTER_API_KEY</code> en <code>.env.local</code> o en
              las variables privadas del servidor. Reinicia Indexa y el monitor para activar el cambio.
            </p>
            {site && (
              <p>Las revisiones de Bing están en pausa. Se conserva el historial de {site.property}.</p>
            )}
          </div>
        ) : site ? (
          <div className="grid gap-1">
            <span className="font-medium wrap-anywhere">{site.property}</span>
            <span className="text-muted-foreground">
              {num(site.eligible)} de {num(total(summary.counts))} URLs en el alcance de Bing. La revisión
              sigue el horario de esta propiedad.
            </span>
            <span className="text-xs text-muted-foreground">
              {num(site.used)} de {num(bingLimits.perDay)} inspecciones en 24 h · Límite local de{" "}
              {num(bingLimits.perMinute)} por minuto entre todos los sitios
            </span>
          </div>
        ) : (
          <div className="grid min-w-0 gap-3">
            <p>
              Elige el sitio verificado de Bing para{" "}
              <strong className="wrap-anywhere">{siteName(summary.site!.property)}</strong>. El recuento
              incluye la variante con www de las propiedades raíz.
            </p>
            {error ? (
              <p role="alert" className="text-destructive-foreground">
                {error}
              </p>
            ) : !properties ? (
              <p className="flex items-center gap-2">
                <Spinner /> Buscando propiedades verificadas…
              </p>
            ) : !properties.length ? (
              <p className="text-muted-foreground">
                No hay sitios verificados que coincidan. Añade o importa la propiedad en <ToolsLink /> y
                actualiza la lista.
              </p>
            ) : (
              <div className="flex min-w-0 flex-wrap gap-2">
                <Select value={property} onValueChange={setSelected} disabled={busy}>
                  <SelectTrigger className="w-full min-w-0 sm:max-w-md" aria-label="Propiedad de Bing">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {properties.map(({ property: value, eligible, inUse }) => (
                      <SelectItem key={value} value={value}>
                        {value} ·{" "}
                        {inUse ? "Ya vinculada" : num(eligible) + (eligible === 1 ? " URL" : " URLs")}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button onClick={() => change("bing-link")} disabled={busy || !choice || choice.inUse}>
                  <Link2 /> Vincular propiedad
                </Button>
              </div>
            )}
            {choice?.inUse ? (
              <p className="text-warning-foreground">
                Esta propiedad de Bing ya está vinculada. Desvincúlala en su sitio actual para cambiarla.
              </p>
            ) : (
              choice &&
              total(summary.counts) > 0 &&
              choice.eligible < total(summary.counts) && (
                <p className="text-warning-foreground">
                  Coinciden {num(choice.eligible)} de {num(total(summary.counts))} URLs. Revisa el protocolo,
                  el subdominio y la ruta de la propiedad de Bing.
                </p>
              )
            )}
          </div>
        )}
        {(configured || site) && (
          <div className="flex flex-wrap gap-2">
            {site ? (
              <Confirm
                title="¿Desvincular esta propiedad?"
                description="Se detendrán las consultas de Bing para este sitio. Si vuelves a vincular la misma propiedad, recuperarás su historial."
                action="Desvincular"
                onConfirm={() => change("bing-unlink")}
              >
                <Button disabled={busy} variant="outline">
                  <Unlink />
                  Desvincular propiedad
                </Button>
              </Confirm>
            ) : (
              siteId && (
                <Button disabled={busy || (!error && !properties)} onClick={reset} variant="outline">
                  <RefreshCw />
                  Actualizar lista
                </Button>
              )
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

type OverviewProps = {
  summary: Summary
  busy: boolean
  checking: boolean
  inspect: () => void
  configure: () => void
}

export function BingOverview({ summary, busy, checking, inspect, configure }: OverviewProps) {
  const { site, configured } = summary.bing
  if (!site)
    return (
      <Card size="sm">
        <CardContent className="flex flex-wrap items-center gap-3">
          <MicrosoftMark />
          <span className="font-medium">Microsoft Bing</span>
          <span className="text-muted-foreground max-sm:order-last max-sm:w-full">
            Compara el rastreo y la posición de tus URLs en Bing.
          </span>
          <Button size="sm" variant="outline" className="ml-auto" onClick={configure} disabled={busy}>
            {configured ? "Vincular Bing" : "Configurar Bing"}
          </Button>
        </CardContent>
      </Card>
    )
  const excluded = total(summary.counts) - site.eligible
  const warning = configured
    ? site.lastError || site.statsError
    : "Las revisiones de Bing están en pausa. Falta la clave en el servidor."
  return (
    <Card>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid min-w-0 gap-1">
            <CardTitle className="flex items-center gap-2">
              <MicrosoftMark />
              Microsoft Bing
            </CardTitle>
            <span className="text-xs wrap-anywhere text-muted-foreground">
              {site.property} ·{" "}
              {checking
                ? "Hasta " +
                  num(bingLimits.perMinute) +
                  " URL por minuto. La revisión puede tardar unos minutos."
                : site.lastCheck
                  ? "Revisión del " + date(site.lastCheck)
                  : "Primera revisión pendiente"}
            </span>
          </div>
          <Button variant="outline" disabled={busy || !configured} onClick={inspect}>
            {checking ? <Spinner /> : <RefreshCw />}
            {checking ? "Revisando Bing…" : "Revisar en Bing"}
          </Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="grid gap-0.5">
            <span className="text-muted-foreground">Páginas en el índice de Bing</span>
            <strong className="text-2xl font-semibold tracking-tight tabular-nums">
              {site.index ? num(site.index.inIndex) : "—"}
            </strong>
            <span className="text-xs text-muted-foreground">
              {site.index
                ? "Sitio completo · " + date(site.index.date + "T12:00:00Z", false)
                : site.lastCheck
                  ? "Bing aún no ofrece este informe"
                  : "Sitio completo"}
            </span>
          </div>
          <div className="grid gap-0.5">
            <span className="text-muted-foreground">URLs rastreadas por Bing</span>
            <strong className="text-2xl font-semibold tracking-tight tabular-nums">
              {num(site.crawled)}{" "}
              <span className="text-base font-normal text-muted-foreground">de {num(site.eligible)}</span>
            </strong>
            <span className="text-xs text-muted-foreground">
              {num(site.pending)} pendientes
              {site.discovered > 0 ? " · " + num(site.discovered) + " solo descubiertas" : ""}
              {site.noData > 0 ? " · " + num(site.noData) + " sin datos" : ""}
              {site.errors > 0 ? " · " + num(site.errors) + " con error" : ""}
              {excluded > 0 ? " · " + num(excluded) + " fuera del prefijo" : ""}
            </span>
          </div>
          <p className="self-center text-[13px] leading-relaxed text-muted-foreground">
            Bing informa el total indexado del sitio. Para cada URL, el rastreo indica que Bing la visitó. La
            indexación individual se verifica en <ToolsLink />.
          </p>
        </div>
        {warning && (
          <p role="alert" className="text-warning-foreground">
            {warning}{" "}
            <button type="button" onClick={configure} className="font-medium underline">
              Ver configuración
            </button>
          </p>
        )}
      </CardContent>
    </Card>
  )
}
