"use client"

import { ExternalLink, RefreshCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardTitle } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import { date, num } from "@/lib/client"
import { total, type Summary, bingLimits } from "@/shared/model"

export function MicrosoftMark() {
  return (
    <span aria-hidden="true" className="grid size-4 shrink-0 grid-cols-2 grid-rows-2 gap-px">
      <span className="bg-[#f25022]" />
      <span className="bg-[#7fba00]" />
      <span className="bg-[#00a4ef]" />
      <span className="bg-[#ffb900]" />
    </span>
  )
}

export function ToolsLink() {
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
