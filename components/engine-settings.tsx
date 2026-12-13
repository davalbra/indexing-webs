"use client"

import { useEffect, useState } from "react"
import { Link2, RefreshCw, Unlink } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { errorText, num, post } from "@/lib/client"
import { bingLimits, siteName, total, type EngineChoice, type Summary } from "@/shared/model"
import { Confirm } from "./dialogs"
import { MicrosoftMark, ToolsLink } from "./bing"
import { YandexLink, YandexMark, YandexSetup } from "./yandex"

type SettingsProps = {
  engine: "bing" | "yandex"
  summary: Summary
  busy: boolean
  perform: (work: () => Promise<void>) => Promise<void>
  refresh: () => Promise<void>
}

export function EngineSettings({ engine, summary, busy, perform, refresh }: SettingsProps) {
  const { configured, site } = summary[engine]
  const yandex = engine === "yandex"
  const name = yandex ? "Yandex" : "Bing"
  const credential = yandex
    ? configured
      ? "Token configurado"
      : "Falta el token"
    : configured
      ? "Clave configurada"
      : "Falta la clave"
  const siteId = summary.site?.id
  const [properties, setProperties] = useState<EngineChoice[]>()
  const [selected, setSelected] = useState("")
  const [error, setError] = useState("")
  const choice = properties?.find((item) => item.property === selected) ?? properties?.[0]
  const property = choice?.property
  useEffect(() => {
    if (!configured || site || !siteId || properties || error) return
    const controller = new AbortController()
    post<{ properties: EngineChoice[] }>(engine + "-properties", { siteId }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setProperties(result.properties)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorText(reason))
      })
    return () => controller.abort()
  }, [engine, configured, site, siteId, properties, error])

  function reset() {
    setError("")
    setSelected("")
    setProperties(undefined)
  }
  function change(action: "link" | "unlink") {
    void perform(async () => {
      await post(engine + "-" + action, { siteId, property: action === "link" ? property : undefined })
      await refresh()
      reset()
      toast.success(
        action === "link"
          ? "Propiedad vinculada. Ya puedes revisar " + name + " desde el resumen."
          : "Propiedad desvinculada de " + name,
      )
    })
  }

  return (
    <Card id={engine + "-settings"} className="min-w-0 scroll-mt-6 md:col-span-2">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {yandex ? (
            <>
              <YandexMark /> Yandex Webmaster
            </>
          ) : (
            <>
              <MicrosoftMark /> Microsoft Bing
            </>
          )}
          <Badge radius="full" variant={configured ? "success-light" : "secondary"}>
            {credential}
          </Badge>
        </CardTitle>
        <CardDescription>
          {yandex
            ? "Consulta las páginas que aparecen en la búsqueda de Yandex y los motivos de exclusión."
            : "Consulta el rastreo y la posición media de las URLs que ya sigues en Google."}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        {!siteId ? (
          <p>Elige primero una propiedad de Google en el resumen.</p>
        ) : !configured && yandex ? (
          <>
            <YandexSetup />
            {site && <p>Las revisiones están en pausa. Conservamos el historial de {site.property}.</p>}
          </>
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
              {num(site.eligible)} de {num(total(summary.counts))} URLs en el alcance de {name}. La revisión
              sigue el horario de esta propiedad.
            </span>
            {"used" in site && (
              <span className="text-xs text-muted-foreground">
                {num(site.used)} de {num(bingLimits.perDay)} inspecciones en 24 h · Límite local de{" "}
                {num(bingLimits.perMinute)} por minuto entre todos los sitios
              </span>
            )}
          </div>
        ) : (
          <div className="grid min-w-0 gap-3">
            <p>
              Elige el sitio verificado de {name} para{" "}
              <strong className="wrap-anywhere">{siteName(summary.site!.property)}</strong>.{" "}
              {yandex
                ? "Usa el mismo protocolo y subdominio, incluido www si corresponde."
                : "El recuento incluye la variante con www de las propiedades raíz."}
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
                No hay sitios verificados que coincidan. Verifica la propiedad en{" "}
                {yandex ? <YandexLink /> : <ToolsLink />} y actualiza la lista.
              </p>
            ) : (
              <div className="flex min-w-0 flex-wrap gap-2">
                <Select value={property} onValueChange={setSelected} disabled={busy}>
                  <SelectTrigger className="w-full min-w-0 sm:max-w-md" aria-label={"Propiedad de " + name}>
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
                <Button onClick={() => change("link")} disabled={busy || !choice || choice.inUse}>
                  <Link2 /> {yandex ? "Vincular Yandex" : "Vincular propiedad"}
                </Button>
              </div>
            )}
            {choice?.inUse ? (
              <p className="text-warning-foreground">
                Esta propiedad de {name} ya está vinculada. Desvincúlala en su sitio actual para cambiarla.
              </p>
            ) : (
              choice &&
              total(summary.counts) > 0 &&
              choice.eligible < total(summary.counts) && (
                <p className="text-warning-foreground">
                  Coinciden {num(choice.eligible)} de {num(total(summary.counts))} URLs. Revisa el protocolo,
                  el subdominio y la ruta de la propiedad de {name}.
                </p>
              )
            )}
          </div>
        )}
        {yandex && configured && (error || site?.lastError) && <YandexSetup />}
        {(configured || site) && (
          <div className="flex flex-wrap gap-2">
            {site ? (
              <Confirm
                title={yandex ? "¿Desvincular Yandex?" : "¿Desvincular esta propiedad?"}
                description={
                  "Se detendrán las consultas de " +
                  name +
                  " para este sitio. Si vuelves a vincular la misma propiedad, recuperarás su historial."
                }
                action="Desvincular"
                onConfirm={() => change("unlink")}
              >
                <Button disabled={busy} variant="outline">
                  <Unlink />
                  {yandex ? "Desvincular Yandex" : "Desvincular propiedad"}
                </Button>
              </Confirm>
            ) : (
              siteId && (
                <Button disabled={busy || (!error && !properties)} onClick={reset} variant="outline">
                  <RefreshCw />
                  {yandex ? "Actualizar sitios de Yandex" : "Actualizar lista"}
                </Button>
              )
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
