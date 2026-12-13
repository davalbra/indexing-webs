"use client"

import { useEffect, useRef, useState } from "react"
import { ExternalLink, Search } from "lucide-react"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { errorText, post } from "@/lib/client"
import type { Site } from "@/shared/model"

type Results = { examined: number; matches: { url: string; position: number }[] }

function BraveSearch({ siteId, busy }: { siteId: number; busy: boolean }) {
  const [query, setQuery] = useState("")
  const [results, setResults] = useState<Results>()
  const [error, setError] = useState("")
  const [checking, setChecking] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  async function check() {
    if (busy || request.current || !query.trim()) return
    const controller = new AbortController()
    request.current = controller
    setChecking(true)
    setError("")
    setResults(undefined)
    try {
      const result = await post<Results>("brave-check", { siteId, query: query.trim() }, controller.signal)
      if (!controller.signal.aborted) setResults(result)
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorText(reason))
    } finally {
      request.current = null
      setChecking(false)
    }
  }

  return (
    <>
      <p className="text-muted-foreground">
        Busca tus URLs entre los primeros 20 resultados web en español de todo el mundo.
      </p>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void check()
        }}
      >
        <Input
          aria-label="Frase para buscar en Brave"
          placeholder="Palabras o frase de búsqueda"
          className="min-w-0 flex-[1_1_13rem]"
          autoComplete="off"
          maxLength={200}
          disabled={busy || checking}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setResults(undefined)
            setError("")
          }}
        />
        <Button variant="outline" disabled={busy || checking || !query.trim()}>
          {checking && <Spinner />}
          {checking ? "Consultando Brave…" : "Buscar · 1 consulta"}
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-warning-foreground">
          {error}
        </p>
      )}
      {results && (
        <div role="status" className="grid min-w-0 gap-2">
          <p className="font-medium">
            {results.matches.length
              ? "Posiciones de tus URLs en Brave"
              : "Ninguna de tus URLs apareció en esta muestra."}
          </p>
          {results.matches.length > 0 && (
            <ul className="grid gap-1.5">
              {results.matches.map(({ position, url }) => (
                <li className="flex items-baseline gap-2" key={url}>
                  <span className="font-semibold tabular-nums">#{position}</span>
                  <span className="wrap-anywhere">{url}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">
            Resultados web revisados: {results.examined}. La ausencia de una URL en esta muestra no significa
            que Brave la haya excluido del índice.
          </p>
        </div>
      )}
    </>
  )
}

type OverviewProps = { site: Site; busy: boolean; configured: boolean; configure: () => void }

export function BraveOverview({ site, busy, configured, configure }: OverviewProps) {
  const domain = site.property.startsWith("sc-domain:")
    ? site.property.slice(10)
    : new URL(site.property).hostname
  return (
    <Card className="min-w-0" role="region" aria-label="Brave Search">
      <CardContent className="grid gap-3">
        <CardTitle className="flex items-center gap-2">
          <Search className="size-4" /> Brave Search
        </CardTitle>
        {configured ? (
          <BraveSearch key={site.id} siteId={site.id} busy={busy} />
        ) : (
          <>
            <p className="wrap-anywhere text-muted-foreground">
              Abre una búsqueda de <strong>site:{domain}</strong> en Brave o configura la API para consultar
              posiciones desde el panel.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <a
                  href={"https://search.brave.com/search?" + new URLSearchParams({ q: "site:" + domain })}
                  target="_blank"
                  rel="noreferrer"
                >
                  Buscar en Brave <ExternalLink />
                </a>
              </Button>
              <Button size="sm" variant="outline" onClick={configure} disabled={busy}>
                Configurar Brave
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

export function BraveSettings({ configured }: { configured: boolean }) {
  return (
    <Card id="brave-settings" className="min-w-0 scroll-mt-6">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Search className="size-4" /> Brave Search
          <Badge radius="full" variant={configured ? "success-light" : "secondary"}>
            {configured ? "Clave configurada" : "Falta la clave"}
          </Badge>
        </CardTitle>
        <CardDescription>
          Cada búsqueda manual usa una consulta de tu plan. Indexa envía a Brave la frase que escribes y
          compara los resultados con tus URLs en el servidor.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 leading-relaxed text-muted-foreground">
        <p>
          Crea una clave del plan Search en{" "}
          <a
            className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
            href="https://api-dashboard.search.brave.com/"
            target="_blank"
            rel="noreferrer"
          >
            Brave Search API <ExternalLink className="size-3.5" />
          </a>
          . Guárdala como <code className="break-all">BRAVE_SEARCH_API_KEY</code> en <code>.env.local</code> o
          en el entorno privado del servidor y reinicia Indexa.
        </p>
        <p>
          Indexa muestra las coincidencias solo en el resumen y no guarda los resultados. Para almacenarlos
          necesitas un plan de Brave con ese permiso.
        </p>
      </CardContent>
    </Card>
  )
}
