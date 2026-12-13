"use client"

import { useEffect, useState } from "react"
import Image from "next/image"
import dynamic from "next/dynamic"
import { useTheme } from "next-themes"
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  ChartNoAxesCombined,
  Radar,
  Sparkles,
  Check,
  ChevronDown,
  ChevronRight,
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
import {
  googleLimits,
  propertyType,
  siteName,
  total,
  type ImportResult,
  type IndexNowReport,
  type PageList,
  type PageQuery,
  type Report,
  type Summary,
} from "@/shared/model"
import { GoogleMark } from "./google-mark"
import { BingOverview } from "./bing"
import { BraveOverview, BraveSettings } from "./brave"
import { IndexNowOverview, IndexNowSettings } from "./indexnow"
import { EngineSettings } from "./engine-settings"
import { YandexOverview } from "./yandex"
import { Overview } from "./overview"
import { Priorities } from "./priorities"
import { SitemapSyncSettings } from "./sitemap-sync"
import { State, Urls } from "./urls"
import { Importer, type ImportProps } from "./importer"
import { AddUrls, Confirm, Connect, Details, Properties, PropertyList } from "./dialogs"

const loading = () => (
  <div role="status" className="flex items-center gap-2 py-6 text-muted-foreground">
    <Spinner /> Cargando informe…
  </div>
)
const Performance = dynamic(() => import("./performance").then((m) => m.Performance), { loading })
const AIVisibility = dynamic(() => import("./ai").then((m) => m.AIVisibility), { loading })
const Crawlers = dynamic(() => import("./crawlers").then((m) => m.Crawlers), { loading })
const Alerts = dynamic(() => import("./alerts").then((m) => m.Alerts), { loading })

const tabs = [
  ["overview", "Resumen", LayoutDashboard],
  ["pages", "URLs", FileText],
  ["changes", "Cambios", ArrowRightLeft],
  ["performance", "Rendimiento", ChartNoAxesCombined],
  ["ai", "Visibilidad IA", Sparkles],
  ["crawlers", "Rastreo", Radar],
] as const
type Tab = (typeof tabs)[number][0] | "alerts" | "settings"

const tabTitle: Record<Tab, string> = {
  overview: "Resumen de indexación",
  pages: "Seguimiento de URLs",
  changes: "Historial de cambios",
  alerts: "Alertas de indexación",
  performance: "Rendimiento en búsquedas",
  ai: "Visibilidad en IA",
  crawlers: "Rastreo de páginas",
  settings: "Configuración",
}
const tabSubtitle: Partial<Record<Tab, string>> = {
  settings: "Cuenta y motores de búsqueda",
  alerts: "Google Search Console y Yandex Webmaster",
  crawlers: "Informes de buscadores y accesos al sitio",
  performance: "Google Search Console · Últimos 28 días completos",
  ai: "Google Search Console · Últimos 28 días completos",
}
type Modal = "connect" | "property" | "add" | number | null

function Changes({ data, open, browse }: { data: Summary; open: (id: number) => void; browse: () => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Cambios de estado</CardTitle>
        <CardDescription>
          Últimas 100 entradas y salidas del índice de Google. Solo se comparan resultados definitivos.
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

export function Dashboard({
  initial,
  initialPages,
  today,
}: {
  initial: Summary
  initialPages?: PageList
  today: string
}) {
  // Abrir el selector no invalida la tabla de URLs de la propiedad actual.
  const [{ data, sites }, setPanel] = useState({ data: initial, sites: initial.sites })
  const [siteList, setSiteList] = useState<"idle" | "loading" | "error">("idle")
  const [tab, setTab] = useState<Tab>("overview")
  const [modal, setModal] = useState<Modal>(null)
  const [filter, setFilter] = useState<PageQuery["status"]>("all")
  const [coverage, setCoverage] = useState<string>()
  const [action, setAction] = useState<
    "select" | "import" | "check" | "bing" | "yandex" | "indexnow" | "save" | null
  >(null)
  const busy = !!action
  const [problem, setProblem] = useState("")
  const { theme, setTheme } = useTheme()
  const { site, changes } = data
  const hasUrls = total(data.counts) > 0
  const comparing = !!(data.bing.site || data.yandex.site)
  const showImport = !!site && !hasUrls && tab !== "settings"
  const reviewing = hasUrls && (tab === "overview" || tab === "pages" || tab === "changes")
  const connect = () => setModal("connect")

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const result = params.get("google")
    if (result) {
      params.delete("google")
      window.history.replaceState(null, "", window.location.pathname + (params.size ? "?" + params : ""))
      if (result === "ok") toast.success("Google conectado")
      else if (result === "cancelled") toast.info("Se canceló la autorización de Google.")
      else toast.error("No se pudo renovar el acceso a Google.")
    }
  }, [])

  useEffect(() => {
    if (siteList !== "loading") return
    const controller = new AbortController()
    post<Pick<Summary, "sites">>("sites", {}, controller.signal)
      .then(({ sites }) => {
        if (controller.signal.aborted) return
        setPanel((current) => ({ ...current, sites }))
        setSiteList("idle")
      })
      .catch(() => {
        if (!controller.signal.aborted) setSiteList("error")
      })
    return () => controller.abort()
  }, [siteList])

  function show(next: Tab, status: PageQuery["status"] = "all", reason?: string) {
    setTab(next)
    setFilter(status)
    setCoverage(reason)
    window.scrollTo(0, 0)
  }
  const add = () => setModal(site ? "add" : "property")
  function configure(engine: "bing" | "yandex" | "brave" | "indexnow") {
    show("settings")
    window.requestAnimationFrame(() => document.getElementById(engine + "-settings")?.scrollIntoView())
  }
  async function refresh(id = site?.id) {
    const next = await post<Summary>("summary", { siteId: id })
    setPanel({ data: next, sites: next.sites })
    setProblem("")
    if (next.site && next.site.id !== site?.id) {
      const location = new URL(window.location.href)
      location.searchParams.set("site", String(next.site.id))
      window.history.replaceState(null, "", location)
    }
  }
  async function perform(work: () => Promise<void>) {
    if (busy) return
    setAction("save")
    try {
      await work()
    } catch (error) {
      setProblem(errorText(error))
      toast.error(errorText(error))
    } finally {
      setAction(null)
    }
  }
  async function select(property: string) {
    if (busy) return
    setAction("select")
    try {
      const selected =
        sites.find((s) => s.property === property) ?? (await post<{ id: number }>("add-site", { property }))
      await refresh(selected.id)
      setModal(null)
      show("overview")
    } finally {
      setAction(null)
    }
  }
  const propertyProps = { sites, select, connect, disabled: busy }

  async function runInspection(
    pageId?: number,
    firstBatch = false,
    motor: "google" | "bing" | "yandex" = "google",
  ) {
    if (!site) return
    const bing = motor === "bing"
    setAction(motor === "google" ? "check" : motor)
    const controller = new AbortController()
    async function progress() {
      try {
        const update = await post<Summary>("summary", { siteId: site?.id }, controller.signal)
        if (!controller.signal.aborted) setPanel({ data: update, sites: update.sites })
      } catch {
        // La actualización final informa cualquier problema de conexión.
      }
      if (!controller.signal.aborted) timer = window.setTimeout(progress, 4000)
    }
    let timer = window.setTimeout(progress, 4000)
    try {
      const pending = bing ? (data.bing.site?.pending ?? 0) : data.counts.pending
      const pendingOnly = !pageId && (firstBatch || pending > 0)
      const r =
        motor === "yandex"
          ? await post<Report>("yandex-inspect", { siteId: site.id })
          : await post<Report>(bing ? "bing-inspect" : "inspect", {
              siteId: site.id,
              pageId,
              pendingOnly,
              firstBatch,
            })
      const text = [
        num(r.checked) + (r.checked === 1 ? " revisada" : " revisadas"),
        !bing && num(r.changes) + (r.changes === 1 ? " cambio" : " cambios"),
        num(r.errors) + (r.errors === 1 ? " error" : " errores"),
        num(r.remaining) + (r.remaining === 1 ? " pendiente" : " pendientes"),
      ]
        .filter(Boolean)
        .join(" · ")
      if (r.message || r.errors) toast.warning(r.message || "Revisión con errores", { description: text })
      else if (motor === "yandex" && r.awaitingData)
        toast.info("Yandex está preparando los datos del sitio.", { description: text })
      else
        toast.success(
          motor === "yandex"
            ? "Yandex actualizado"
            : bing
              ? "Bing actualizado"
              : r.remaining
                ? "Lote revisado"
                : "Revisión completada",
          {
            description: text,
          },
        )
      if (r.reconnect && motor === "google") connect()
    } finally {
      controller.abort()
      window.clearTimeout(timer)
      await refresh()
    }
  }
  function inspect(pageId?: number) {
    void perform(() => runInspection(pageId))
  }
  function inspectBing(pageId?: number) {
    void perform(() => runInspection(pageId, false, "bing"))
  }
  function notifyChanges(operation: "enable" | "disable" | "check") {
    if (!site) return
    void perform(async () => {
      setAction("indexnow")
      try {
        if (operation === "disable") {
          await post("indexnow-disable", { siteId: site.id })
          toast.success("IndexNow en pausa")
          return
        }
        const result = await post<IndexNowReport>("indexnow-" + operation, { siteId: site.id })
        const description = [
          `${num(result.checked)} revisadas`,
          `${num(result.sent)} enviadas`,
          result.skipped && `${num(result.skipped)} sin confirmar`,
        ]
          .filter(Boolean)
          .join(" · ")
        if (result.skipped) toast.warning("Revisión parcial de IndexNow", { description })
        else if (result.baseline) toast.success("IndexNow activado", { description })
        else if (result.receipt === 202)
          toast.info("Envío recibido, clave pendiente de validación", { description })
        else
          toast.success(result.sent ? "IndexNow aceptó el envío" : "Sin cambios que notificar", {
            description,
          })
      } finally {
        await refresh()
      }
    })
  }
  const indexNowProps = {
    site,
    info: data.indexNow,
    busy,
    running: action === "indexnow",
    run: notifyChanges,
  }
  const submit: ImportProps["submit"] = async (kind, input, review) => {
    if (!site || busy) throw new Error("Hay otra operación en curso.")
    setAction("import")
    try {
      const result = await post<ImportResult>("import", { siteId: site.id, kind, input })
      if (!result.added)
        throw new Error(
          "Todas las URLs válidas ya están en seguimiento." +
            (result.rejected
              ? " Se descartaron " + num(result.rejected) + " inválidas o ajenas a la propiedad."
              : ""),
        )
      const skipped = [
        result.duplicates && num(result.duplicates) + " duplicadas",
        result.rejected && num(result.rejected) + " inválidas o ajenas a la propiedad",
      ].filter(Boolean)
      toast.success(num(result.added) + (result.added === 1 ? " URL añadida" : " URLs añadidas"), {
        description: skipped.length ? "Se omitieron " + skipped.join(" y ") + "." : undefined,
      })
      setModal(null)
      show("overview")
      try {
        await refresh()
        if (review) await runInspection(undefined, true)
      } catch (error) {
        setProblem("Las URLs se guardaron. " + errorText(error))
      }
    } finally {
      setAction(null)
    }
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
        <div className="mx-auto flex max-w-[1344px] flex-wrap items-center gap-x-1 px-4 sm:gap-x-3 sm:px-7 lg:gap-x-4 lg:px-10">
          <button
            onClick={() => show("overview")}
            className="flex h-[70px] items-center gap-1.5 text-[24px] font-bold tracking-[-.055em] max-lg:h-15 max-sm:text-xl"
            aria-label="Indexa, ir al resumen"
          >
            <Image src="/logo.svg" width={35} height={35} alt="" className="max-sm:size-7" priority />
            Indexa
          </button>
          <div className="h-6 w-px bg-border max-sm:hidden" />
          {site && (
            <DropdownMenu onOpenChange={(open) => setSiteList(open ? "loading" : "idle")}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  disabled={busy}
                  className="min-w-0 max-sm:flex-1 max-sm:gap-1 max-sm:px-1"
                  aria-label={"Elegir propiedad, actual " + siteName(site.property)}
                >
                  <Globe2 className="text-muted-foreground max-sm:hidden" />
                  <span className="max-w-40 truncate">{siteName(site.property)}</span>
                  {siteList === "loading" ? (
                    <Spinner aria-label="Actualizando propiedades" />
                  ) : (
                    <ChevronDown className="text-muted-foreground" />
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-72">
                {siteList === "error" && (
                  <p role="alert" className="px-2 py-1.5 text-xs text-muted-foreground">
                    Se muestra la última lista disponible. Vuelve a abrir el menú para actualizarla.
                  </p>
                )}
                {sites.map((s) => (
                  <DropdownMenuItem
                    key={s.id}
                    onSelect={() => {
                      if (s.id !== site.id)
                        void perform(async () => {
                          await refresh(s.id)
                          show("overview")
                        })
                    }}
                  >
                    <span className="grid min-w-0">
                      <span className="truncate">{siteName(s.property)}</span>
                      <span className="text-xs text-muted-foreground">{propertyType(s.property)}</span>
                    </span>
                    {s.id === site.id && <Check className="ml-auto" />}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => setModal("property")}>
                  <Plus />
                  Añadir propiedad
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {hasUrls && (
            <nav
              aria-label="Navegación principal"
              className="grid grid-cols-3 self-stretch max-xl:order-last max-xl:w-full max-xl:[&>button]:h-11 sm:flex sm:justify-between sm:gap-2 xl:ml-2 xl:gap-5 2xl:gap-7"
            >
              {tabs.map(([key, label, Icon]) => (
                <button
                  key={key}
                  aria-current={tab === key ? "page" : undefined}
                  onClick={() => show(key)}
                  className={
                    "relative flex items-center justify-center gap-1.5 rounded-sm font-medium transition-colors hover:text-primary max-sm:text-xs " +
                    (tab === key
                      ? "text-primary after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full after:bg-primary"
                      : "text-muted-foreground")
                  }
                >
                  <Icon className="size-4 max-sm:hidden" />
                  {label}
                  {key === "changes" && changes.length > 0 && (
                    <Badge variant="primary-light" radius="full" className="max-[375px]:hidden">
                      {changes.length}
                    </Badge>
                  )}
                </button>
              ))}
            </nav>
          )}
          <div className="ml-auto flex items-center gap-0.5 sm:gap-1">
            {hasUrls && (
              <Button
                variant={tab === "alerts" ? "secondary" : "ghost"}
                size="icon"
                aria-current={tab === "alerts" ? "page" : undefined}
                aria-label={
                  data.unreadAlerts ? "Alertas, " + num(data.unreadAlerts) + " sin leer" : "Alertas"
                }
                title="Alertas"
                className="relative"
                onClick={() => show("alerts")}
              >
                <Bell />
                {data.unreadAlerts > 0 && (
                  <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold text-white">
                    {data.unreadAlerts > 99 ? "99+" : data.unreadAlerts}
                  </span>
                )}
              </Button>
            )}
            <Button
              variant={tab === "settings" ? "secondary" : "ghost"}
              size="icon"
              title="Configuración"
              aria-label="Configuración"
              aria-current={tab === "settings" ? "page" : undefined}
              onClick={() => show(tab === "settings" && !hasUrls ? "overview" : "settings")}
            >
              <Settings2 />
            </Button>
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
              aria-label="Cerrar sesión"
              disabled={busy}
              onClick={() => end("logout")}
            >
              <LogOut />
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto flex max-w-[1344px] flex-col gap-5 px-4 py-6 sm:px-7 lg:px-10 lg:py-8">
        <div className="flex flex-wrap items-center justify-between gap-4 pb-1">
          <div className="grid min-w-0 gap-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">
                {tab === "settings"
                  ? tabTitle.settings
                  : !site
                    ? "Elige una propiedad"
                    : showImport
                      ? "Añade tus primeras URLs"
                      : tabTitle[tab]}
              </h1>
              {site && reviewing && (
                <Badge variant={site.enabled ? "success-light" : "secondary"} radius="full">
                  <span className="size-1.5 rounded-full bg-current" />
                  {site.enabled ? "Revisión diaria" : "En pausa"}
                </Badge>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
              <span className="inline-flex items-center gap-2">
                {(reviewing || tab === "ai" || tab === "performance" || showImport) && <GoogleMark />}
                {tabSubtitle[tab] ?? "Google Search Console"}
              </span>
              {reviewing && (
                <>
                  <span className="size-1 rounded-full bg-muted-foreground/60 max-sm:hidden" />
                  <span role="status" className="max-sm:w-full">
                    {action === "check"
                      ? "Revisando URLs en Google…"
                      : data.lastCheck
                        ? "Última revisión " + date(data.lastCheck)
                        : "Primera revisión pendiente"}
                  </span>
                </>
              )}
            </div>
          </div>
          {reviewing && (
            <div className="flex flex-wrap items-center gap-2.5 max-sm:w-full">
              <Button
                size="lg"
                variant="outline"
                className="max-sm:flex-1"
                disabled={busy}
                onClick={() => inspect()}
              >
                {action === "check" ? <Spinner /> : <RefreshCw />}
                {action === "check"
                  ? "Revisando…"
                  : data.counts.pending > 0
                    ? comparing
                      ? "Pendientes en Google"
                      : "Revisar pendientes"
                    : comparing
                      ? "Revisar en Google"
                      : "Revisar ahora"}
              </Button>
              <Button size="lg" className="max-sm:flex-1" disabled={busy} onClick={add}>
                <Plus />
                Añadir URLs
              </Button>
            </div>
          )}
        </div>
        {tab === "overview" && data.unreadAlerts > 0 && (
          <Alert variant="warning">
            <Bell />
            <AlertTitle>
              {data.unreadAlerts === 1
                ? "Tienes una alerta de indexación sin leer"
                : "Tienes " + num(data.unreadAlerts) + " alertas de indexación sin leer"}
            </AlertTitle>
            <AlertDescription>
              Comprueba qué páginas salieron del índice y cuáles ya volvieron.
              <Button variant="outline" size="sm" onClick={() => show("alerts")}>
                Ver alertas
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {(problem || site?.lastError) && (
          <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>{problem ? "No se completó la operación" : "Revisión pendiente"}</AlertTitle>
            <AlertDescription>
              {problem || site?.lastError}
              <Button
                size="sm"
                variant="outline"
                onClick={() => (problem ? void perform(() => refresh()) : inspect())}
                disabled={busy}
              >
                {problem ? "Actualizar panel" : "Reintentar"}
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
                <Button disabled={busy} onClick={connect}>
                  <GoogleMark />
                  Volver a autorizar
                </Button>
                <Confirm
                  title="¿Desconectar Google?"
                  description="Se borrará el token guardado y se cerrará la sesión. Las revisiones se detendrán hasta que vuelvas a conectarte. El historial se conserva."
                  action="Desconectar"
                  onConfirm={() => end("disconnect")}
                >
                  <Button variant="outline" disabled={busy}>
                    Desconectar
                  </Button>
                </Confirm>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Revisión automática</CardTitle>
                <CardDescription>
                  {site ? siteName(site.property) : "Añade una propiedad para empezar."}
                </CardDescription>
              </CardHeader>
              <CardContent className="grid gap-3">
                <p>
                  En Vercel, la revisión diaria está programada para las 07:00 de Ecuador continental. En
                  local, deja <code>pnpm monitor</code> en ejecución para revisar las URLs pendientes del día.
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
                      Google · {num(data.used)} de {num(googleLimits.perDay)} consultas en 24 h
                    </span>
                  </div>
                )}
              </CardContent>
            </Card>
            {site && (
              <SitemapSyncSettings
                key={site.id}
                site={site}
                busy={busy}
                perform={perform}
                refresh={refresh}
              />
            )}
            {(["bing", "yandex"] as const).map((engine) => (
              <EngineSettings
                key={engine + site?.id}
                engine={engine}
                summary={data}
                busy={busy}
                perform={perform}
                refresh={refresh}
              />
            ))}
            <IndexNowSettings {...indexNowProps} />
            <BraveSettings access={data.brave} />
            <Card className="md:col-span-2">
              <CardHeader>
                <CardTitle>Cómo leer el monitor</CardTitle>
              </CardHeader>
              <CardContent className="grid gap-3 leading-relaxed text-muted-foreground">
                <p>
                  Importa un sitemap o elige las páginas con impresiones en Google. Las impresiones indican
                  que la página apareció en búsquedas durante el período. La inspección muestra la última
                  versión que conoce Google.
                </p>
                <p>
                  La cobertura divide las URLs indexadas entre todas las que monitoreas. Las pendientes aún no
                  se han revisado con éxito. En las que figuran sin veredicto, Google no confirmó el estado.
                  La gráfica de evolución aparece a partir del segundo día con datos.
                </p>
                <p>
                  Abre una URL para ver sus motivos, canónicas y revisiones. En «Cambios» verás las entradas y
                  salidas del índice de Google. Las fechas corresponden a la hora de Ecuador continental.
                </p>
              </CardContent>
            </Card>
          </div>
        ) : !site ? (
          <Card className="w-full max-w-2xl">
            <CardHeader>
              <CardTitle>Tus propiedades de Google</CardTitle>
              <CardDescription>
                Selecciona el sitio que quieres monitorear. Después podrás elegir sus URLs.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <PropertyList {...propertyProps} />
            </CardContent>
          </Card>
        ) : showImport ? (
          <Card className="w-full max-w-3xl">
            <CardHeader>
              <CardTitle className="wrap-anywhere">{siteName(site.property)}</CardTitle>
              <CardDescription>
                Elige un sitemap, consulta páginas con impresiones en Google o añade tus propias URLs.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Importer key={site.id} first site={site} submit={submit} connect={connect} />
            </CardContent>
          </Card>
        ) : tab === "performance" ? (
          <Performance site={site} busy={busy} />
        ) : tab === "ai" ? (
          <AIVisibility key={site.id} site={site} busy={busy} />
        ) : tab === "crawlers" ? (
          <Crawlers key={site.id} site={site} busy={busy} open={setModal} />
        ) : tab === "alerts" ? (
          <Alerts key={site.id} site={site} busy={busy} perform={perform} refresh={refresh} open={setModal} />
        ) : tab === "changes" ? (
          <Changes data={data} open={setModal} browse={() => show("pages")} />
        ) : (
          <>
            {tab === "overview" && (
              <>
                <Overview summary={data} today={today} onFilter={(s, reason) => show("pages", s, reason)} />
                <Priorities key={site.id} items={data.priorities} open={setModal} />
                <BingOverview
                  summary={data}
                  busy={busy}
                  checking={action === "bing"}
                  inspect={() => inspectBing()}
                  configure={() => configure("bing")}
                />
                <YandexOverview
                  summary={data}
                  busy={busy}
                  checking={action === "yandex"}
                  inspect={() => void perform(() => runInspection(undefined, false, "yandex"))}
                  configure={() => configure("yandex")}
                />
                <div className="grid min-w-0 gap-4 lg:grid-cols-2">
                  <IndexNowOverview {...indexNowProps} configure={() => configure("indexnow")} />
                  <BraveOverview
                    key={site.id}
                    site={site}
                    busy={busy}
                    access={data.brave}
                    configure={() => configure("brave")}
                  />
                </div>
              </>
            )}
            <Urls
              key={site.id + tab + filter + coverage}
              initialPages={data === initial ? initialPages : undefined}
              initialCoverage={coverage}
              busy={busy}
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
          if (!open && action !== "select" && action !== "import") setModal(null)
        }}
      >
        {modal === "connect" && <Connect siteId={site?.id} />}
        {modal === "property" && <Properties {...propertyProps} />}
        {modal === "add" && site && <AddUrls site={site} submit={submit} connect={connect} />}
        {typeof modal === "number" && site && (
          <Details
            id={modal}
            summary={data}
            busy={busy}
            check={() => inspect(modal)}
            checkBing={() => inspectBing(modal)}
            prioritize={(enabled) =>
              void perform(async () => {
                await post("priority", { siteId: site.id, pageId: modal, enabled })
                await refresh()
                toast.success(enabled ? "Añadida a tus prioridades" : "Prioridad eliminada")
              })
            }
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
