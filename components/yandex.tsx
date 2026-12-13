"use client"

import { useState } from "react"
import { ExternalLink, RefreshCw, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { date, num } from "@/lib/client"
import { total, type History, type Summary } from "@/shared/model"
import { State } from "./urls"

export function YandexMark() {
  return (
    <span
      aria-hidden="true"
      className="grid size-4 shrink-0 place-items-center rounded-full bg-[#fc3f1d] font-sans text-xs leading-none font-semibold text-white"
    >
      Я
    </span>
  )
}

export function YandexLink() {
  return (
    <a
      href="https://webmaster.yandex.com/"
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
    >
      Yandex Webmaster <ExternalLink className="size-3.5" />
    </a>
  )
}

// El identificador público solo sirve para construir el enlace de autorización.
// Yandex muestra el token en su propia página de verificación.
export function YandexSetup() {
  const [clientId, setClientId] = useState("")
  const valid = /^[a-z0-9]+$/i.test(clientId.trim())
  const params = new URLSearchParams({
    response_type: "token",
    client_id: clientId.trim(),
    redirect_uri: "https://oauth.yandex.com/verification_code",
  })
  return (
    <div className="grid min-w-0 gap-2 leading-relaxed text-muted-foreground">
      <p>
        Verifica el sitio con el mismo protocolo y subdominio de tus URLs en <YandexLink />.
      </p>
      <p>
        Guarda el token OAuth en <code className="break-all">YANDEX_WEBMASTER_TOKEN</code> en{" "}
        <code>.env.local</code> o en el entorno privado del servidor. Reinicia Indexa y el monitor.
      </p>
      <details className="min-w-0">
        <summary className="cursor-pointer font-medium text-primary">Cómo obtener el token de Yandex</summary>
        <ol className="mt-2 grid list-decimal gap-2 pl-5 marker:font-semibold">
          <li>
            Crea una aplicación para acceso a la API en{" "}
            <a
              className="font-medium text-primary hover:underline"
              href="https://oauth.yandex.com/client/new/api"
              target="_blank"
              rel="noreferrer"
            >
              Yandex OAuth
            </a>
            . Puedes llamarla Indexa. Selecciona los permisos{" "}
            <code className="break-all">webmaster:hostinfo</code> y{" "}
            <code className="break-all">webmaster:verify</code>.
          </li>
          <li>
            Comprueba que la dirección de retorno sea{" "}
            <code className="break-all">{params.get("redirect_uri")}</code> y copia el Client ID de la
            aplicación.
            <div className="my-2 flex min-w-0 flex-wrap items-center gap-2">
              <Input
                className="min-w-0 sm:max-w-xs"
                placeholder="Client ID público"
                aria-label="Client ID público de Yandex"
                autoComplete="off"
                spellCheck={false}
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
              />
              {valid ? (
                <Button asChild size="sm" variant="outline">
                  <a href={"https://oauth.yandex.com/authorize?" + params} target="_blank" rel="noreferrer">
                    Autorizar en Yandex <ExternalLink />
                  </a>
                </Button>
              ) : (
                <Button disabled size="sm" variant="outline">
                  Autorizar en Yandex <ExternalLink />
                </Button>
              )}
            </div>
            <span className="text-xs">
              Solo el identificador público de la aplicación. Mantén el token y el Client Secret en privado.
            </span>
          </li>
          <li>
            Autoriza la aplicación en Yandex. Copia el token que te mostrará Yandex directamente en la
            variable privada del servidor.
          </li>
        </ol>
      </details>
    </div>
  )
}

type OverviewProps = {
  summary: Summary
  busy: boolean
  checking: boolean
  inspect: () => void
  configure: () => void
}

export function YandexOverview({ summary, busy, checking, inspect, configure }: OverviewProps) {
  const { site, configured } = summary.yandex
  if (!site)
    return (
      <Card size="sm">
        <CardContent className="flex flex-wrap items-center gap-3">
          <YandexMark />
          <span className="font-medium">Yandex Webmaster</span>
          <span className="text-muted-foreground max-sm:order-last max-sm:w-full">
            Consulta qué páginas aparecen en las búsquedas de Yandex.
          </span>
          <Button size="sm" variant="outline" className="ml-auto" onClick={configure} disabled={busy}>
            {configured ? "Vincular Yandex" : "Configurar Yandex"}
          </Button>
        </CardContent>
      </Card>
    )
  const outside = total(summary.counts) - site.eligible
  const waiting = configured && site.awaitingData
  const firstReport = waiting && !site.lastCheck
  const warning = configured
    ? site.lastError || site.statsError
    : "Revisiones en pausa. Falta el token de Yandex en el servidor."
  return (
    <Card>
      <CardContent className="grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="grid min-w-0 gap-1">
            <CardTitle className="flex items-center gap-2">
              <YandexMark />
              Yandex Webmaster
            </CardTitle>
            <span className="text-xs wrap-anywhere text-muted-foreground">
              {site.property} ·{" "}
              {site.lastCheck ? "Revisión del " + date(site.lastCheck) : "Primera revisión pendiente"}
            </span>
          </div>
          <Button disabled={busy || !configured} variant="outline" onClick={inspect}>
            {checking ? <Spinner /> : <RefreshCw />}
            {checking ? "Consultando Yandex…" : "Revisar en Yandex"}
          </Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="grid gap-0.5">
            <span className="text-muted-foreground">En la búsqueda de Yandex</span>
            <strong className="text-2xl font-semibold tracking-tight tabular-nums">
              {firstReport ? "—" : num(site.indexed)}{" "}
              <span className="text-base font-normal text-muted-foreground">de {num(site.eligible)}</span>
            </strong>
            <span className="text-xs text-muted-foreground">
              {!firstReport && (
                <>
                  {num(site.excluded)} excluidas · {num(site.unknown)} sin veredicto ·{" "}
                </>
              )}
              {num(site.pending)} pendientes
              {outside > 0 && " · " + num(outside) + " fuera del sitio"}
            </span>
          </div>
          <div className="grid gap-0.5">
            <span className="text-muted-foreground">Sitio completo en Yandex</span>
            <strong className="text-2xl font-semibold tracking-tight tabular-nums">
              {site.totals ? num(site.totals.searchable) : "—"}
            </strong>
            <span className="text-xs text-muted-foreground">
              {site.totals
                ? num(site.totals.excluded) + " excluidas · " + date(site.totalsAt, false)
                : waiting
                  ? "Informe en preparación"
                  : "Informe sin datos"}
            </span>
          </div>
          <div className="self-center text-[13px] leading-relaxed text-muted-foreground">
            {waiting ? (
              <p role="status">
                Yandex está preparando los datos del sitio.{" "}
                {firstReport ? "La propiedad ya está verificada." : "Se conserva la última revisión."} Puedes
                volver a consultar más tarde.
              </p>
            ) : (
              <p>
                Para ver los motivos de exclusión, añade tus URLs a «Páginas importantes» en <YandexLink />.
                Las que faltan en la muestra quedan sin veredicto.
              </p>
            )}
          </div>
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

export function YandexDetails({ info }: { info: History }) {
  const page = info.page.yandex
  const detail = page?.detail
  return (
    <section className="grid min-w-0 gap-3 rounded-lg border bg-muted/50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Yandex Webmaster</h3>
        {page && <State status={page.status} />}
      </div>
      {!page ? (
        <p className="text-muted-foreground">Esta URL queda fuera del sitio vinculado en Yandex.</p>
      ) : (
        <>
          {page.error && (
            <p className="text-warning-foreground">
              <TriangleAlert className="mr-1 inline size-4" />
              {page.error}
            </p>
          )}
          <div className="grid gap-1 text-[13px] text-muted-foreground">
            <p className="font-medium text-foreground">
              {detail?.coverageState ?? "Revisa el sitio desde el resumen para consultar Yandex."}
            </p>
            {detail?.yandexSource && (
              <p>
                Fuente ·{" "}
                {detail.yandexSource === "important"
                  ? "Páginas importantes"
                  : "Muestra de páginas en la búsqueda"}
              </p>
            )}
            {detail?.lastCrawlTime && <p>Último rastreo · {date(detail.lastCrawlTime)}</p>}
            {detail?.httpStatus && <p>Respuesta HTTP · {detail.httpStatus}</p>}
            {detail?.searchDate && <p>Versión de la página · {date(detail.searchDate)}</p>}
            {page.checkedAt && <p>Revisión del {date(page.checkedAt)}</p>}
          </div>
          {info.yandexEntries.length > 0 && (
            <details className="text-[13px]">
              <summary className="cursor-pointer font-medium">Historial de Yandex</summary>
              <div className="mt-2 grid max-h-36 gap-2 overflow-y-auto text-muted-foreground">
                {info.yandexEntries.map((entry, i) => (
                  <div key={i} className="flex flex-wrap justify-between gap-x-2">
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
