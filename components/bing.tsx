"use client"

import { useEffect, useRef, useState } from "react"
import { ExternalLink, Link2, RefreshCw, Unlink } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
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
  const { connected, site } = summary.bing
  const siteId = summary.site?.id
  const key = useRef<HTMLInputElement>(null)
  const [properties, setProperties] = useState<BingChoice[]>()
  const [selected, setSelected] = useState("")
  const [error, setError] = useState("")
  const choice = properties?.find((item) => item.property === selected) ?? properties?.[0]
  const property = choice?.property
  useEffect(() => {
    if (!connected || site || !siteId || properties || error) return
    const controller = new AbortController()
    post<{ properties: BingChoice[] }>("bing-properties", { siteId }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setProperties(result.properties)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorText(reason))
      })
    return () => controller.abort()
  }, [connected, site, siteId, properties, error])

  function reset() {
    setError("")
    setSelected("")
    setProperties(undefined)
  }
  function connect() {
    void perform(async () => {
      const apiKey = key.current?.value.trim()
      if (!apiKey) throw new Error("Introduce la clave API de Bing Webmaster Tools.")
      const result = await post<{ properties: BingChoice[] }>("bing-connect", { siteId, apiKey })
      if (key.current) key.current.value = ""
      setProperties(result.properties)
      await refresh()
      toast.success("Bing conectado")
    })
  }
  function change(action: "bing-link" | "bing-unlink" | "bing-disconnect") {
    void perform(async () => {
      await post(action, { siteId, property: action === "bing-link" ? property : undefined })
      await refresh()
      reset()
      toast.success(
        {
          "bing-link": "Propiedad vinculada. Ya puedes revisar Bing desde el resumen.",
          "bing-unlink": "Propiedad desvinculada de Bing",
          "bing-disconnect": "Bing desconectado",
        }[action],
      )
    })
  }

  return (
    <Card className="min-w-0 md:col-span-2">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <MicrosoftMark /> Microsoft Bing
          <Badge radius="full" variant={connected ? "success-light" : "secondary"}>
            {connected ? "Conectado" : "Sin conectar"}
          </Badge>
        </CardTitle>
        <CardDescription>
          Consulta el rastreo y la posición media de las URLs que ya sigues en Google.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        {!siteId ? (
          <p>Elige primero una propiedad de Google en el resumen.</p>
        ) : !connected ? (
          <div className="grid items-start gap-4 lg:grid-cols-2 lg:gap-8">
            <div className="grid gap-1.5 leading-relaxed text-muted-foreground">
              <p>
                Verifica tu sitio en <ToolsLink /> o impórtalo desde Search Console.
              </p>
              <p>
                Abre <strong>Configuración → Acceso a API → Clave API</strong>. Copia la clave de tu cuenta y
                pégala aquí.
              </p>
            </div>
            <form
              className="grid min-w-0 gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                connect()
              }}
            >
              <label htmlFor="bing-key" className="font-medium">
                Clave API de Bing
              </label>
              <div className="flex gap-2 max-sm:flex-col">
                <Input
                  ref={key}
                  id="bing-key"
                  type="password"
                  autoComplete="off"
                  maxLength={512}
                  required
                  disabled={busy}
                  placeholder="Pega tu clave API"
                />
                <Button type="submit" disabled={busy}>
                  Conectar Bing
                </Button>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                La clave se guarda cifrada en el servidor. Indexa solo hace consultas de lectura.
              </p>
            </form>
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
              {num(bingLimits.perMinute)} por minuto
            </span>
          </div>
        ) : (
          <div className="grid min-w-0 gap-3">
            <p>
              Elige el sitio verificado de Bing para{" "}
              <strong className="wrap-anywhere">{siteName(summary.site!.property)}</strong>. Solo se
              consultarán las URLs que coincidan con su prefijo.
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
        {connected && (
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
            <Confirm
              title="¿Desconectar Bing?"
              description="Se borrará la clave guardada y se detendrán las revisiones de Bing en todas tus propiedades. Se conservan los historiales y la conexión de Google."
              action="Desconectar Bing"
              onConfirm={() => change("bing-disconnect")}
            >
              <Button disabled={busy} variant="outline">
                Desconectar Bing
              </Button>
            </Confirm>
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
  const { site, connected } = summary.bing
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
            {connected ? "Vincular Bing" : "Conectar Bing"}
          </Button>
        </CardContent>
      </Card>
    )
  const excluded = total(summary.counts) - site.eligible
  const warning = site.lastError || site.statsError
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
              {site.lastCheck ? "Revisión del " + date(site.lastCheck) : "Primera revisión pendiente"}
            </span>
          </div>
          <Button variant="outline" disabled={busy} onClick={inspect}>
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
              Sitio completo{site.index ? " · " + date(site.index.date + "T12:00:00Z", false) : ""}
            </span>
          </div>
          <div className="grid gap-0.5">
            <span className="text-muted-foreground">URLs rastreadas por Bing</span>
            <strong className="text-2xl font-semibold tracking-tight tabular-nums">
              {num(site.crawled)}{" "}
              <span className="text-base font-normal text-muted-foreground">de {num(site.eligible)}</span>
            </strong>
            <span className="text-xs text-muted-foreground">
              {num(site.pending)} pendientes{site.errors > 0 ? " · " + num(site.errors) + " con error" : ""}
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
