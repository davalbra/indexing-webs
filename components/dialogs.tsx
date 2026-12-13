"use client"
import { useEffect, useState, type ReactNode } from "react"
import { Check, ExternalLink, FileText, Link2, ListPlus, RotateCw, Trash2, TriangleAlert } from "lucide-react"
import { toast } from "sonner"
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
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { State } from "./urls"
import { date, errorText, num, post } from "@/lib/client"
import { siteName, type History, type Summary } from "@/shared/model"

import { GoogleMark } from "./google-mark"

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

export function Connect() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function connect() {
    setBusy(true)
    try {
      const { url } = await post<{ url: string }>("connect")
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

export function Properties({ onAdded }: { onAdded: (id: number) => Promise<void> }) {
  const [items, setItems] = useState<string[]>()
  const [attempt, retry] = useState(0)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let ignore = false
    post<{ properties: string[] }>("properties")
      .then((r) => {
        if (!ignore) setItems(r.properties)
      })
      .catch((e) => {
        if (!ignore) setError(errorText(e))
      })
    return () => {
      ignore = true
    }
  }, [attempt])
  async function select(property: string) {
    setBusy(true)
    try {
      const { id } = await post<{ id: number }>("add-site", { property })
      await onAdded(id)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Añadir propiedad</DialogTitle>
        <DialogDescription>Elige un dominio o prefijo verificado de Search Console.</DialogDescription>
      </DialogHeader>
      {error ? (
        <Problem
          message={error}
          retry={() => {
            setError("")
            retry((n) => n + 1)
          }}
        />
      ) : !items ? (
        <Skeleton className="h-20" />
      ) : !items.length ? (
        <a
          href="https://search.google.com/search-console"
          className="text-primary underline"
          target="_blank"
          rel="noreferrer"
        >
          Verifica tu primera propiedad en Search Console
        </a>
      ) : (
        <div className="grid max-h-[55vh] gap-2 overflow-y-auto">
          {items.map((p) => (
            <Button
              key={p}
              variant="outline"
              className="justify-start"
              disabled={busy}
              onClick={() => select(p)}
            >
              <span className="truncate">{p}</span>
            </Button>
          ))}
        </div>
      )}
    </DialogContent>
  )
}

export function AddUrls({ site, done }: { site: NonNullable<Summary["site"]>; done: () => Promise<void> }) {
  const [kind, choose] = useState("manual")
  const [input, setInput] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  async function submit() {
    setBusy(true)
    try {
      const r = await post<{ added: number; duplicates: number; rejected: number }>("import", {
        siteId: site.id,
        kind,
        input,
      })
      toast.success(num(r.added) + " URLs añadidas", {
        description:
          num(r.duplicates) + " duplicadas y " + num(r.rejected) + " inválidas o ajenas a la propiedad.",
      })
      await done()
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  const root = site.property.startsWith("sc-domain:")
    ? "https://" + siteName(site.property) + "/"
    : site.property
  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Añadir URLs</DialogTitle>
        <DialogDescription>Propiedad seleccionada · {site.property}</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["manual", "Lista", ListPlus],
            ["sitemap", "Sitemap", Link2],
            ["xml", "Archivo XML", FileText],
          ] as const
        ).map(([key, name, Icon]) => (
          <Button
            key={key}
            variant={kind === key ? "secondary" : "outline"}
            size="sm"
            aria-pressed={kind === key}
            onClick={() => {
              choose(key)
              setInput("")
              setError("")
            }}
          >
            <Icon />
            {name}
          </Button>
        ))}
      </div>
      {kind === "manual" ? (
        <label className="grid gap-2">
          Una URL completa por línea
          <Textarea
            rows={7}
            className="max-h-72"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder={root + "\n" + root + "blog/"}
          />
        </label>
      ) : kind === "sitemap" ? (
        <label className="grid gap-2">
          URL pública del sitemap
          <Input
            type="url"
            value={input}
            placeholder={root + "sitemap.xml"}
            onChange={(event) => setInput(event.target.value)}
          />
        </label>
      ) : (
        <label className="grid gap-2">
          Sitemap XML de hasta 4 MB
          <Input
            type="file"
            accept=".xml,text/xml,application/xml"
            onChange={async (event) => {
              const file = event.target.files?.[0]
              setInput("")
              setError("")
              if (file && file.size <= 4_000_000) setInput(await file.text())
              else if (file) setError("Usa un XML de menos de 4 MB o indica la dirección del sitemap.")
            }}
          />
        </label>
      )}
      <p className="text-xs text-muted-foreground">
        Se omiten duplicados. Las nuevas URLs quedarán pendientes hasta la próxima revisión manual o
        programada.
      </p>
      {error && <Problem message={error} />}
      <DialogFooter>
        <Button disabled={busy || !input.trim()} onClick={submit}>
          {busy ? <Spinner /> : <Check />}Añadir al monitor
        </Button>
      </DialogFooter>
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

export function Details({
  summary,
  id,
  check,
  remove,
  busy,
}: {
  summary: Summary
  id: number
  check: () => void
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
  return (
    <DialogContent className="max-h-[88dvh] overflow-y-auto sm:max-w-xl">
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
            <State status={info.page.status} />
            {info.page.coverage}
          </div>
          {info.page.error && <Problem message={info.page.error} />}
          <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 border-y py-4 text-[13px]">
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
                <dd className="min-w-0 break-words">{val ? meanings[val] || val : "Sin datos"}</dd>
              </div>
            ))}
          </dl>
          {d?.inspectionResultLink && (
            <a
              className="flex items-center gap-1 text-primary"
              target="_blank"
              rel="noreferrer"
              href={d.inspectionResultLink}
            >
              Abrir en Search Console <ExternalLink className="size-4" />
            </a>
          )}
          <div className="grid gap-2">
            <h3 className="font-semibold">Últimas revisiones</h3>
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
              description="Se eliminarán la URL y sus revisiones del monitor. Los datos de Google no se modifican."
              action="Quitar URL"
              onConfirm={remove}
            >
              <Button variant="destructive" disabled={busy}>
                <Trash2 />
                Quitar URL
              </Button>
            </Confirm>
            <Button onClick={check} disabled={busy}>
              {busy ? <Spinner /> : <RotateCw />}Revisar URL
            </Button>
          </DialogFooter>
        </>
      )}
    </DialogContent>
  )
}
