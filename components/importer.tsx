"use client"

import { useEffect, useId, useState } from "react"
import { Check, FileCode2, FileText, Link2, ListPlus, RefreshCw, Search, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Badge } from "@/components/reui/badge"
import { errorText, num, post } from "@/lib/client"
import {
  firstBatchSize,
  maxRequestBytes,
  siteName,
  type ImportKind,
  type Preview,
  type SearchPage,
  type Site,
  type Sources,
} from "@/shared/model"
import { GoogleMark } from "./google-mark"

type Submit = (kind: ImportKind, input: string, review: boolean) => Promise<void>
type Mode = ImportKind | "search"
export type ImportProps = {
  site: Site
  first: boolean
  submit: Submit
  connect: () => void
}

function Notice({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <Alert variant="warning">
      <TriangleAlert />
      <AlertDescription>
        {text}
        {retry && (
          <Button size="sm" variant="outline" onClick={retry}>
            <RefreshCw />
            Reintentar
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

function Loading({ label }: { label: string }) {
  return (
    <div role="status" className="grid gap-3">
      <span className="flex items-center gap-2 text-muted-foreground">
        <Spinner />
        {label}
      </span>
      <Skeleton className="h-7 w-full" />
      <Skeleton className="h-7 w-3/4" />
    </div>
  )
}

function pathLabel(input: string) {
  const url = new URL(input)
  return url.pathname === "/" && !url.search ? url.host + "/" : url.host + url.pathname + url.search
}

type Action = (kind: ImportKind, input: string) => void
type FormActions = { run: Action; busy: boolean; review: boolean; toggle: (value: boolean) => void }

function ImportButtons({
  run,
  busy,
  review,
  toggle,
  kind,
  input,
  count,
}: FormActions & { kind: ImportKind; input: string; count?: number }) {
  const id = useId()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      <div className="flex min-w-0 items-start gap-2">
        <Checkbox
          id={id}
          checked={review}
          disabled={busy}
          onCheckedChange={(v) => toggle(v === true)}
          className="mt-0.5"
        />
        <label htmlFor={id} className="grid cursor-pointer gap-0.5">
          <span className="font-medium">Revisar al añadir</span>
          <span className="text-xs text-muted-foreground">
            Hasta {firstBatchSize} pendientes en la primera revisión.
          </span>
        </label>
      </div>
      <Button
        size="lg"
        disabled={busy || !input.trim()}
        className="max-sm:w-full"
        onClick={() => run(kind, input)}
      >
        {busy ? <Spinner /> : <Check />}
        {busy
          ? "Añadiendo…"
          : (review ? "Añadir y revisar" : "Añadir al monitor") +
            (count !== undefined ? " (" + num(count) + ")" : "")}
      </Button>
    </div>
  )
}

function Selection({
  items,
  source,
  actions,
}: {
  items: { url: string; impressions?: number; clicks?: number }[]
  source?: { kind: ImportKind; input: string; available: number }
  actions: FormActions
}) {
  const [skip, setSkip] = useState<Set<string>>(new Set())
  const id = useId()
  const large = source && source.available > items.length
  const count = large ? source.available : items.length - skip.size
  return (
    <>
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-2 pb-2">
          {large ? (
            <p className="text-xs text-muted-foreground">
              Vista previa de {items.length} de {num(count)} URLs nuevas
            </p>
          ) : (
            <div className="flex items-center gap-3">
              <Checkbox
                id={id}
                disabled={actions.busy}
                checked={skip.size === 0 ? true : count === 0 ? false : "indeterminate"}
                onCheckedChange={(v) => setSkip(new Set(v === true ? [] : items.map((p) => p.url)))}
              />
              <label htmlFor={id} className="cursor-pointer font-medium">
                Seleccionar todas
              </label>
            </div>
          )}
          <Badge variant="secondary" radius="full">
            {num(count)} {count === 1 ? "URL" : "URLs"}
          </Badge>
        </div>
        <div className="grid max-h-56 divide-y overflow-y-auto overscroll-contain border-y">
          {items.map(({ url, clicks, impressions }, i) => (
            <div key={url} className="flex min-w-0 items-center gap-3 py-2.5 pr-2">
              {!large && (
                <Checkbox
                  id={id + "-" + i}
                  disabled={actions.busy}
                  checked={!skip.has(url)}
                  onCheckedChange={(value) =>
                    setSkip((current) => {
                      const next = new Set(current)
                      if (value) next.delete(url)
                      else next.add(url)
                      return next
                    })
                  }
                />
              )}
              <label
                htmlFor={large ? undefined : id + "-" + i}
                title={url}
                className="min-w-0 flex-1 cursor-pointer wrap-anywhere"
              >
                {pathLabel(url)}
                {impressions !== undefined && (
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    {num(impressions)} {impressions === 1 ? "impresión" : "impresiones"} · {num(clicks ?? 0)}{" "}
                    {clicks === 1 ? "clic" : "clics"}
                  </span>
                )}
              </label>
            </div>
          ))}
        </div>
      </div>
      <ImportButtons
        {...actions}
        count={count}
        kind={large ? source.kind : "manual"}
        input={
          large
            ? source.input
            : items
                .filter((p) => !skip.has(p.url))
                .map((p) => p.url)
                .join("\n")
        }
      />
    </>
  )
}

function SitemapPreview({ site, input, actions }: { site: Site; input: string; actions: FormActions }) {
  const [data, setData] = useState<Preview>()
  const [error, setError] = useState("")
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    post<Preview>("preview", { siteId: site.id, kind: "sitemap", input }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result)
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(errorText(reason))
      })
    return () => controller.abort()
  }, [site.id, input, attempt])
  if (error)
    return (
      <Notice
        text={error}
        retry={() => {
          setError("")
          retry((v) => v + 1)
        }}
      />
    )
  if (!data) return <Loading label="Leyendo el sitemap…" />
  if (!data.available)
    return (
      <p role="status" className="flex items-start gap-2 text-muted-foreground">
        <Check className="size-4 shrink-0" />
        Todas las URLs válidas de este sitemap ya están en seguimiento.
        {data.rejected > 0 && " Se descartaron " + num(data.rejected) + " inválidas o ajenas a la propiedad."}
      </p>
    )
  return (
    <>
      {(data.rejected > 0 || data.duplicates > 0) && (
        <p className="text-xs text-muted-foreground">
          Se omiten {num(data.duplicates)} repetidas y {num(data.rejected)} inválidas o ajenas a esta
          propiedad.
        </p>
      )}
      <Selection
        items={data.urls.map((url) => ({ url }))}
        source={{ kind: "sitemap", input, available: data.available }}
        actions={actions}
      />
    </>
  )
}

function Sitemaps({ site, maps, actions }: { site: Site; maps: string[]; actions: FormActions }) {
  const [selected, setSelected] = useState(maps[0] || "custom")
  const [address, setAddress] = useState("")
  const [read, setRead] = useState("")
  const target = selected === "custom" ? read : selected
  return (
    <>
      {maps.length > 0 && (
        <div className="grid min-w-0 gap-2">
          <span className="text-xs text-muted-foreground">Sitemaps enviados a Google Search Console</span>
          <Select value={selected} disabled={actions.busy} onValueChange={setSelected}>
            <SelectTrigger
              aria-label="Sitemap"
              className="w-full min-w-0 [&_[data-slot=select-value]]:truncate"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="max-w-[var(--radix-select-trigger-width)]">
              {maps.map((url) => (
                <SelectItem value={url} key={url}>
                  <span className="truncate">{url}</span>
                </SelectItem>
              ))}
              <SelectItem value="custom">Usar otra dirección</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {selected === "custom" && (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            setRead(address.trim())
          }}
        >
          <label htmlFor="sitemap-url" className="font-medium">
            Dirección pública del sitemap
          </label>
          <div className="flex gap-2">
            <Input
              id="sitemap-url"
              type="url"
              required
              placeholder="https://"
              value={address}
              disabled={actions.busy}
              onChange={(e) => {
                setAddress(e.target.value)
                setRead("")
              }}
            />
            <Button type="submit" variant="outline" disabled={actions.busy || !address.trim()}>
              <Search />
              Buscar
            </Button>
          </div>
        </form>
      )}
      {target && <SitemapPreview key={target} site={site} input={target} actions={actions} />}
    </>
  )
}

function SearchResults({
  pages,
  tracked,
  actions,
}: {
  pages: SearchPage[]
  tracked: number
  actions: FormActions
}) {
  if (!pages.length)
    return (
      <p className="text-muted-foreground">
        {tracked > 0
          ? "Ya monitoreas todas las páginas que devolvió Google."
          : "Google no devolvió páginas con impresiones en los últimos 28 días. Puedes usar un sitemap o pegar tus URLs."}
      </p>
    )
  return (
    <>
      <p className="text-sm leading-relaxed text-muted-foreground">
        Google sugiere hasta 100 páginas con impresiones en los últimos 28 días. La inspección confirmará su
        estado actual.
        {tracked > 0 && " Ya monitoreas " + num(tracked) + " de las que devolvió Google."}
      </p>
      <Selection items={pages} actions={actions} />
    </>
  )
}

const methods = [
  ["sitemap", "Sitemap", FileText],
  ["search", "Google", GoogleMark],
  ["manual", "Pegar URLs", ListPlus],
  ["xml", "Archivo XML", FileCode2],
] as const

export function Importer({ site, first, submit, connect }: ImportProps) {
  const [sources, setSources] = useState<Sources>()
  const [sourceError, setSourceError] = useState("")
  const [attempt, retry] = useState(0)
  const [chosen, choose] = useState<Mode>()
  const [input, setInput] = useState("")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState("")
  const [review, toggle] = useState(true)
  const [reading, setReading] = useState(false)
  const root = site.property.startsWith("sc-domain:")
    ? "https://" + siteName(site.property) + "/"
    : site.property

  useEffect(() => {
    const controller = new AbortController()
    post<Sources>("sources", { siteId: site.id }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setSources(result)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setSourceError(errorText(err))
      })
    return () => controller.abort()
  }, [site.id, attempt])
  const mode =
    chosen ??
    (sources
      ? sources.sitemaps.length && (first || !sources.pages.length)
        ? "sitemap"
        : sources.pages.length
          ? "search"
          : "manual"
      : sourceError
        ? "manual"
        : undefined)
  const failure = sourceError || sources?.sitemapError || sources?.pageError
  const run: Action = (kind, body) => {
    if (busy) return
    setBusy(true)
    setProblem("")
    void submit(kind, body, review)
      .catch((err) => setProblem(errorText(err)))
      .finally(() => setBusy(false))
  }
  const actions = { run, busy, review, toggle }
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Origen de las URLs">
        {methods.map(([key, label, Icon]) => (
          <Button
            key={key}
            variant={key === mode ? "secondary" : "outline"}
            aria-pressed={key === mode}
            size="sm"
            disabled={busy || reading}
            onClick={() => {
              if (mode !== key) {
                choose(key)
                setProblem("")
                setInput("")
              }
            }}
          >
            <Icon />
            {label}
            {key === "search" && !!sources?.pages.length && " (" + num(sources.pages.length) + ")"}
          </Button>
        ))}
      </div>
      {failure && (
        <Alert variant="warning">
          <TriangleAlert />
          <AlertDescription>
            {sources?.reconnect ? "Google necesita que renueves el acceso." : failure}
            {sources?.reconnect ? (
              <Button size="sm" variant="outline" onClick={connect}>
                Conectar Google
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setSources(undefined)
                  setSourceError("")
                  retry((v) => v + 1)
                }}
              >
                Reintentar
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
      {!sources && !sourceError && mode !== "manual" && mode !== "xml" && (
        <Loading label="Buscando URLs en Search Console…" />
      )}
      {mode === "search" && sources && !sources.pageError && (
        <SearchResults pages={sources.pages} tracked={sources.tracked} actions={actions} />
      )}
      {mode === "sitemap" && (sources || sourceError) && (
        <Sitemaps site={site} maps={sources?.sitemaps ?? []} actions={actions} />
      )}
      {mode === "manual" && (
        <>
          <label className="grid gap-2">
            Una URL completa por línea
            <Textarea
              rows={6}
              className="max-h-60"
              value={input}
              disabled={busy}
              onChange={(e) => setInput(e.target.value)}
              placeholder={root}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || input.split("\n").some((v) => v.trim() === root)}
            className="justify-self-start"
            onClick={() => setInput((current) => [current.trim(), root].filter(Boolean).join("\n"))}
          >
            <Link2 /> Añadir página principal
          </Button>
        </>
      )}
      {mode === "xml" && (
        <label className="grid gap-2">
          Sitemap XML · Hasta 4 MB por solicitud
          <Input
            type="file"
            accept=".xml,text/xml,application/xml"
            disabled={busy || reading}
            onChange={async (e) => {
              setProblem("")
              setInput("")
              const file = e.target.files?.[0]
              if (!file) return
              if (file.size > maxRequestBytes) {
                setProblem("Usa un archivo XML de hasta 4 MB o indica la dirección del sitemap.")
                return
              }
              setReading(true)
              try {
                setInput(await file.text())
              } catch {
                setProblem("No se pudo leer el archivo.")
              } finally {
                setReading(false)
              }
            }}
          />
        </label>
      )}
      {(mode === "manual" || mode === "xml") && (
        <>
          <p className="text-xs text-muted-foreground">
            Se omiten duplicados y direcciones ajenas a {siteName(site.property)}.
          </p>
          <ImportButtons {...actions} input={input} kind={mode} />
        </>
      )}
      {problem && <Notice text={problem} />}
    </div>
  )
}
