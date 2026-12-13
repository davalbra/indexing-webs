"use client"

import Image from "next/image"
import { useEffect, useState } from "react"
import { useTheme } from "next-themes"
import { ChevronDown, Database, KeyRound, LockKeyhole, Moon, RefreshCw, ShieldCheck, Sun } from "lucide-react"
import { toast } from "sonner"
import { Alert, AlertDescription } from "@/components/reui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import { GoogleMark } from "./google-mark"
import { errorText, post } from "@/lib/client"

const messages: Record<string, string> = {
  expired: "La autorización caducó. Inténtalo de nuevo.",
  cancelled: "Se canceló la autorización de Google. Puedes volver a intentarlo.",
  denied: "Esta cuenta no tiene acceso al panel.",
  failed: "No se pudo autorizar a Google. Comprueba los permisos e inténtalo de nuevo.",
  database: "No se pudo guardar la conexión. Comprueba que Postgres esté configurado.",
}

const steps = [
  {
    name: "Conectar Neon Postgres",
    icon: Database,
    content: (
      <>
        Crea una base Neon desde Storage en Vercel. Vincula el proyecto y aplica el esquema con{" "}
        <code>pnpm db:migrate</code> usando la conexión directa a Postgres.
      </>
    ),
  },
  {
    name: "Configurar el acceso a Google",
    icon: KeyRound,
    content: (
      <>
        Activa la{" "}
        <a
          href="https://console.cloud.google.com/apis/library/searchconsole.googleapis.com"
          className="text-primary underline"
          target="_blank"
          rel="noreferrer"
        >
          API de Search Console
        </a>{" "}
        y crea un cliente OAuth web. Registra la dirección del panel seguida de{" "}
        <code>/api/google/callback</code> como URI de redirección.
      </>
    ),
  },
  {
    name: "Autorizar tu cuenta",
    icon: ShieldCheck,
    content: (
      <>
        Define el correo autorizado y los secretos privados que indica el README en las variables de entorno
        del servidor. Reinicia el entorno local o vuelve a desplegar en Vercel para aplicar los cambios. Luego
        inicia sesión con Google.
      </>
    ),
  },
]

export function Setup({ configured }: { configured: boolean }) {
  const { theme, setTheme } = useTheme()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    const result = new URLSearchParams(window.location.search).get("google")
    if (result) {
      window.history.replaceState(null, "", window.location.pathname)
      if (Object.hasOwn(messages, result)) toast.error(messages[result])
    }
    if (sessionStorage.getItem("indexa-recheck")) {
      sessionStorage.removeItem("indexa-recheck")
      if (!configured) toast.info("Aún faltan variables de entorno en el servidor.")
    }
  }, [configured])

  async function connect() {
    setBusy(true)
    if (!configured) {
      sessionStorage.setItem("indexa-recheck", "1")
      window.location.reload()
      return
    }
    try {
      const { url } = await post<{ url: string }>("connect")
      window.location.assign(url)
    } catch (e) {
      setBusy(false)
      setError(errorText(e))
    }
  }
  return (
    <>
      <header className="border-b bg-background">
        <div className="mx-auto flex h-17 max-w-6xl items-center gap-3 px-5 sm:px-8">
          <div className="flex items-center gap-1.5 text-2xl font-bold tracking-[-.055em]">
            <Image src="/logo.svg" width={35} height={35} alt="" priority />
            Indexa
          </div>
          <span className="ml-auto flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <LockKeyhole className="size-3.5" />
            Acceso privado
          </span>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Cambiar tema"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            <Moon className="dark:hidden" />
            <Sun className="hidden dark:block" />
          </Button>
        </div>
      </header>
      <main className="mx-auto grid max-w-4xl gap-7 px-5 py-8 sm:px-8 sm:py-14 lg:py-20">
        <section className="grid items-center gap-4 md:grid-cols-[1.3fr_1fr]">
          <div className="flex flex-col items-start gap-4">
            <div className="flex items-center gap-2 font-medium text-muted-foreground">
              <GoogleMark />
              Google Search Console
            </div>
            <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Monitor de indexación</h1>
            <p className="max-w-md text-base leading-relaxed text-muted-foreground">
              Consulta qué páginas aparecen en el índice de Google, cuándo las rastreó por última vez y cuáles
              ganaron o perdieron la indexación.
            </p>
            {configured && (
              <>
                <Button size="lg" disabled={busy} onClick={connect}>
                  {busy && <Spinner />}Continuar con Google
                </Button>
                <p className="text-xs text-muted-foreground">
                  Solo la cuenta autorizada puede entrar. El acceso a Search Console es de solo lectura.
                </p>
              </>
            )}
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
          </div>
          <Image
            src="/inspection.svg"
            alt=""
            width={360}
            height={240}
            priority
            className="w-full max-md:hidden"
          />
        </section>
        {!configured && (
          <Card>
            <CardHeader>
              <CardTitle>Configuración inicial</CardTitle>
              <p className="text-sm text-muted-foreground">
                Completa estos pasos para empezar a monitorear tus URLs.
              </p>
            </CardHeader>
            <CardContent className="grid gap-4">
              <div className="grid divide-y border-y">
                {steps.map(({ icon: Icon, name, content }) => (
                  <details key={name} className="group py-4">
                    <summary className="flex cursor-pointer list-none items-center gap-3 font-medium">
                      <span className="flex size-8 items-center justify-center rounded-full bg-accent text-accent-foreground">
                        <Icon className="size-4" />
                      </span>
                      {name}
                      <ChevronDown className="ml-auto size-4 text-muted-foreground group-open:rotate-180" />
                    </summary>
                    <p className="pt-2 pr-6 pl-11 leading-relaxed text-muted-foreground">{content}</p>
                  </details>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-muted-foreground">
                  Guarda las credenciales fuera del repositorio.
                </p>
                <Button size="lg" disabled={busy} onClick={connect}>
                  {busy ? <Spinner /> : <RefreshCw />}Verificar configuración
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </main>
    </>
  )
}
