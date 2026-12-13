"use client"

import { useEffect, useState } from "react"
import Image from "next/image"
import { useTheme } from "next-themes"
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  FileText,
  Globe2,
  LayoutDashboard,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Settings2,
  Sun,
  TriangleAlert,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog } from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { Badge } from "@/components/reui/badge"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { date, errorText, num, post } from "@/lib/client"
import { siteName, total, type PageQuery, type Report, type Summary } from "@/shared/model"
import { GoogleMark } from "./google-mark"
import { Overview } from "./overview"
import { State, Urls } from "./urls"
import { AddUrls, Confirm, Connect, Details, Properties } from "./dialogs"

const tabs = [
  ["overview", "Resumen", LayoutDashboard],
  ["pages", "URLs", FileText],
  ["changes", "Cambios", ArrowRightLeft],
  ["settings", "Configuración", Settings2],
] as const
type Tab = (typeof tabs)[number][0]
type Modal = "connect" | "property" | "add" | number | null

function Changes({ data, open, browse }: { data: Summary; open: (id: number) => void; browse: () => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cambios de estado</CardTitle>
        <CardDescription>
          Últimas 100 entradas y salidas del índice. Solo se comparan resultados definitivos.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid divide-y">
        {data.changes.map((c) => (
          <button
            className="flex flex-wrap items-center gap-3 py-4 text-left transition-colors hover:text-primary"
            key={c.id}
            onClick={() => open(c.pageId)}
          >
            <span className="grid min-w-0 flex-1 basis-64 gap-1">
              <span className="truncate font-medium">{c.url}</span>
              <span className="text-xs text-muted-foreground">
                {date(c.date)} · {c.coverage}
              </span>
            </span>
            <State status={c.previous} />
            <ArrowRight className="size-4 text-muted-foreground" />
            <State status={c.status} />
            <ChevronRight className="size-4" />
          </button>
        ))}
        {!data.changes.length && (
          <div className="flex flex-col items-center gap-3 py-10">
            <p>Sin cambios de indexación registrados.</p>
            <Button size="sm" variant="outline" onClick={browse}>
              Consultar URLs
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

export function Dashboard({ initial, today }: { initial: Summary; today: string }) {
  const [data, setData] = useState(initial)
  const [tab, setTab] = useState<Tab>("overview")
  const [modal, setModal] = useState<Modal>(null)
  const [filter, setFilter] = useState<PageQuery["status"]>("all")
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState("")
  const { theme, setTheme } = useTheme()
  const { site, changes } = data

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const result = params.get("google")
    if (result) {
      window.history.replaceState(null, "", window.location.pathname)
      if (result === "ok") toast.success("Google conectado")
      else toast.error("No se pudo renovar el acceso a Google.")
    }
  }, [])

  function show(next: Tab, status: PageQuery["status"] = "all") {
    setTab(next)
    setFilter(status)
    window.scrollTo(0, 0)
  }
  const add = () => setModal(site ? "add" : "property")
  async function refresh(id = site?.id) {
    const next = await post<Summary>("summary", { siteId: id })
    setData(next)
    setProblem("")
  }
  async function perform(work: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    try {
      await work()
    } catch (error) {
      setProblem(errorText(error))
      toast.error(errorText(error))
    } finally {
      setBusy(false)
    }
  }
  function inspect(pageId?: number) {
    if (!site) return
    void perform(async () => {
      const r = await post<Report>("inspect", { siteId: site.id, pageId })
      const text =
        num(r.checked) +
        " revisadas · " +
        num(r.changes) +
        " cambios · " +
        num(r.errors) +
        " errores · " +
        num(r.remaining) +
        " pendientes"
      if (r.message || r.errors) toast.warning(r.message || "Revisión con errores", { description: text })
      else toast.success("Revisión completada", { description: text })
      await refresh()
    })
  }
  function end(action: "disconnect" | "logout") {
    void perform(async () => {
      await post(action)
      window.location.reload()
    })
  }
  return (
    <>
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-[1344px] flex-wrap items-center gap-x-3 px-4 sm:px-7 lg:gap-x-6 lg:px-10">
          <button
            onClick={() => show("overview")}
            className="flex h-[70px] items-center gap-1.5 text-[24px] font-bold tracking-[-.055em] max-lg:h-15"
            aria-label="Indexa, ir al resumen"
          >
            <Image src="/logo.svg" width={35} height={35} alt="" priority />
            Indexa
          </button>
          <div className="h-6 w-px bg-border max-sm:hidden" />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                disabled={busy}
                className="min-w-0 max-sm:max-w-[46vw]"
                aria-label="Elegir propiedad"
              >
                <Globe2 className="text-muted-foreground" />
                <span className="max-w-44 truncate">{site ? siteName(site.property) : "Elegir sitio"}</span>
                <ChevronDown className="text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-72">
              {data.sites.map((s) => (
                <DropdownMenuItem
                  key={s.id}
                  onSelect={() => {
                    if (s.id !== site?.id)
                      void perform(async () => {
                        await refresh(s.id)
                        show("overview")
                      })
                  }}
                >
                  <span className="truncate">{s.property}</span>
                  {s.id === site?.id && <Check className="ml-auto" />}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setModal("property")}>
                <Plus />
                Añadir propiedad
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <nav
            aria-label="Navegación principal"
            className="flex self-stretch gap-5 max-lg:order-last max-lg:h-12 max-lg:w-full max-lg:justify-between max-sm:gap-2 lg:ml-5 xl:gap-8"
          >
            {tabs.map(([key, label, Icon]) => (
              <button
                key={key}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => show(key)}
                className={
                  "relative flex items-center gap-1.5 font-medium transition-colors hover:text-primary max-sm:text-xs " +
                  (tab === key
                    ? "text-primary after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full after:bg-primary"
                    : "text-muted-foreground")
                }
              >
                <Icon className="size-4 max-sm:hidden" />
                {label}
                {key === "changes" && changes.length > 0 && (
                  <Badge variant="primary-light" radius="full">
                    {changes.length}
                  </Badge>
                )}
              </button>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Cambiar tema"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              <Moon className="dark:hidden" />
              <Sun className="hidden dark:block" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="Ayuda"
              onClick={() => show("settings")}
              className="max-sm:hidden"
            >
              <CircleHelp />
            </Button>
            <Button variant="ghost" size="icon" aria-label="Cerrar sesión" onClick={() => end("logout")}>
              <LogOut />
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto flex max-w-[1344px] flex-col gap-5 px-4 py-6 sm:px-7 lg:px-10 lg:py-8">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-1">
          <div className="grid gap-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">
                {
                  {
                    overview: "Resumen de indexación",
                    pages: "Seguimiento de URLs",
                    changes: "Historial de cambios",
                    settings: "Configuración",
                  }[tab]
                }
              </h1>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
              <GoogleMark />
              Google Search Console
              <span className="size-1 rounded-full bg-muted-foreground/60" />
              {data.lastCheck ? "Última revisión " + date(data.lastCheck) : "Sin revisiones"}
            </div>
          </div>
          {tab !== "settings" && (
            <div className="flex flex-wrap items-center gap-2.5">
              {!!site && (
                <Button
                  size="lg"
                  variant="outline"
                  disabled={busy || !total(data.counts)}
                  onClick={() => inspect()}
                >
                  {busy ? <Spinner /> : <RefreshCw />}Revisar ahora
                </Button>
              )}
              <Button size="lg" disabled={busy} onClick={add}>
                <Plus />
                {site ? "Añadir URLs" : "Añadir propiedad"}
              </Button>
            </div>
          )}
        </div>
        {(problem || site?.lastError) && (
          <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>Revisión pendiente</AlertTitle>
            <AlertDescription>
              {problem || site?.lastError}
              <Button
                size="sm"
                variant="outline"
                onClick={() => (problem ? void perform(() => refresh()) : inspect())}
                disabled={busy}
              >
                Reintentar
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {tab === "settings" ? (
          <div className="grid gap-4 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Google Search Console</CardTitle>
                <CardDescription>Acceso de solo lectura a tus propiedades.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-2">
                <Button onClick={() => setModal("connect")}>
                  <GoogleMark />
                  Volver a autorizar
                </Button>
                <Confirm
                  title="¿Desconectar Google?"
                  description="Se borrará el token guardado y se cerrará la sesión. Las revisiones se detendrán hasta que vuelvas a conectarte. El historial se conserva."
                  action="Desconectar"
                  onConfirm={() => end("disconnect")}
                >
                  <Button variant="outline">Desconectar</Button>
                </Confirm>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Revisión automática</CardTitle>
                <CardDescription>
                  {site ? site.property : "Añade una propiedad para empezar."}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <p>
                  Vercel ejecuta la revisión diaria en producción. En local, inicia el proceso con{" "}
                  <code>pnpm monitor</code>.
                </p>
                {site && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={site.enabled ? "success-light" : "secondary"}>
                      {site.enabled ? "Habilitada" : "En pausa"}
                    </Badge>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await post("schedule", { siteId: site.id, enabled: !site.enabled })
                          await refresh()
                        })
                      }
                    >
                      {site.enabled ? "Pausar" : "Reanudar"}
                    </Button>
                    <span className="text-xs text-muted-foreground">
                      {num(data.used)} de 2.000 consultas en 24 h
                    </span>
                  </div>
                )}
              </CardContent>
            </Card>
            <Card className="md:col-span-2">
              <CardHeader>
                <CardTitle>Cómo leer el monitor</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 leading-relaxed text-muted-foreground">
                <p>
                  Elige una propiedad, añade URLs individuales o un sitemap y pulsa «Revisar ahora». La API
                  devuelve la última versión conocida por Google. El rastreo y la revisión pueden tener fechas
                  distintas.
                </p>
                <p>
                  La cobertura divide las URLs indexadas entre el total de URLs monitoreadas. «Por revisar»
                  agrupa las páginas pendientes y las que Google todavía no ha clasificado. Los indicadores
                  comparan el estado actual con el primer registro del período elegido.
                </p>
                <p>
                  Abre una URL para ver sus motivos, canónicas y revisiones. En «Cambios» verás las entradas y
                  salidas del índice. Las fechas corresponden a la hora de Ecuador continental.
                </p>
              </CardContent>
            </Card>
          </div>
        ) : !site ? (
          <Card>
            <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
              <Globe2 className="size-9 text-primary" />
              <p className="text-lg font-medium">Elige tu primera propiedad de Google</p>
              <p className="text-muted-foreground">Luego podrás añadir las URLs que quieres monitorear.</p>
              <Button onClick={add}>Elegir propiedad</Button>
            </CardContent>
          </Card>
        ) : tab === "changes" ? (
          <Changes data={data} open={setModal} browse={() => show("pages")} />
        ) : (
          <>
            {tab === "overview" && (
              <Overview summary={data} today={today} onFilter={(s) => show("pages", s)} />
            )}
            <Urls
              key={site.id + tab + filter}
              initialFilter={filter}
              summary={data}
              openPage={setModal}
              add={add}
            />
          </>
        )}
      </main>
      <Dialog
        open={modal !== null}
        onOpenChange={(open) => {
          if (!open) setModal(null)
        }}
      >
        {modal === "connect" && <Connect />}
        {modal === "property" && (
          <Properties
            onAdded={async (id) => {
              await refresh(id)
              setModal("add")
              show("overview")
            }}
          />
        )}
        {modal === "add" && site && (
          <AddUrls
            site={site}
            done={async () => {
              await refresh()
              setModal(null)
              show("pages")
            }}
          />
        )}
        {typeof modal === "number" && site && (
          <Details
            id={modal}
            summary={data}
            busy={busy}
            check={() => inspect(modal)}
            remove={() =>
              void perform(async () => {
                await post("remove", { siteId: site.id, pageId: modal })
                setModal(null)
                await refresh()
                toast.success("URL eliminada del monitor")
              })
            }
          />
        )}
      </Dialog>
    </>
  )
}
