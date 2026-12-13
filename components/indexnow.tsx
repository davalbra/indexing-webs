"use client"

import { Radio, RefreshCw } from "lucide-react"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Spinner } from "@/components/ui/spinner"
import { date, num } from "@/lib/client"
import type { IndexNowStatus, Site } from "@/shared/model"
import { Confirm } from "./dialogs"

type Props = {
  site: Site | null
  info: IndexNowStatus
  busy: boolean
  running: boolean
  run: (action: "enable" | "disable" | "check") => void
}

function Title({ site, info }: Pick<Props, "site" | "info">) {
  const active = info.linked && info.compatible && site?.enabled
  return (
    <CardTitle className="flex flex-wrap items-center gap-2">
      <Radio className="size-4" /> IndexNow
      <Badge radius="full" variant={active ? "success-light" : "secondary"}>
        {active ? "Activo" : info.linked ? "En pausa" : "Sin activar"}
      </Badge>
    </CardTitle>
  )
}

export function IndexNowOverview({
  site,
  info,
  busy,
  running,
  run,
  configure,
}: Props & { configure: () => void }) {
  const { notification, linked, compatible } = info
  return (
    <Card className="min-w-0" role="region" aria-label="IndexNow">
      <CardContent className="grid gap-3">
        <Title site={site} info={info} />
        {linked ? (
          <div className="grid gap-1.5 wrap-anywhere text-muted-foreground">
            <p>
              <strong className="font-medium text-foreground">
                {num(info.pages)} {info.pages === 1 ? "URL" : "URLs"}
              </strong>{" "}
              · {info.host} · {date(info.latestCheck)}
            </p>
            {notification ? (
              <p>
                Último envío el {date(notification.at)} · {num(notification.count)}{" "}
                {notification.count === 1 ? "URL" : "URLs"} ·{" "}
                {notification.receipt === 202 ? "Recibido, clave pendiente de validación" : "Aceptado"}
              </p>
            ) : (
              <p>Aún no se han enviado cambios a Bing y Yandex.</p>
            )}
            {!compatible && <p>Comprueba el dominio y la clave en el servidor.</p>}
            {info.lastError && (
              <p role="alert" className="text-warning-foreground">
                {info.lastError}
              </p>
            )}
            {info.skipped > 0 && (
              <p className="text-warning-foreground">
                Sin confirmar en la última revisión · {num(info.skipped)}
              </p>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground">
            Avisa a Bing y Yandex cuando publiques, modifiques o retires páginas de tu sitemap.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {linked && compatible && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => run("check")}>
              {running ? <Spinner /> : <RefreshCw />}
              {running ? "Comprobando…" : "Comprobar y avisar"}
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={busy} onClick={configure}>
            Configurar IndexNow
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

export function IndexNowSettings({ site, info, busy, running, run }: Props) {
  return (
    <Card id="indexnow-settings" className="min-w-0 scroll-mt-6">
      <CardHeader>
        <Title site={site} info={info} />
        <CardDescription>
          Indexa compara el HTML de las páginas del sitemap una vez al día. El aviso a Bing y Yandex no
          garantiza la indexación.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 wrap-anywhere leading-relaxed text-muted-foreground">
        {!site ? (
          <p>Elige una propiedad para activar IndexNow.</p>
        ) : !info.configured ? (
          <p>
            Define <code>INDEXNOW_HOST</code> y <code>INDEXNOW_KEY</code> en el servidor. Publica la clave en
            un archivo de texto con su mismo nombre y extensión <code>.txt</code> en la raíz del sitio.
          </p>
        ) : !info.compatible ? (
          <p>
            El dominio configurado en el servidor debe coincidir con la propiedad y el vínculo de IndexNow.
          </p>
        ) : (
          <p>
            Origen ·{" "}
            <a
              className="text-primary hover:underline"
              href={`https://${info.host}/sitemap.xml`}
              target="_blank"
              rel="noreferrer"
            >
              {info.host}/sitemap.xml
            </a>
            {!site.enabled && " · La revisión diaria del sitio está en pausa."}
          </p>
        )}
        {site && (info.linked || info.compatible) && (
          <div>
            <Confirm
              title={info.linked ? "¿Pausar IndexNow?" : "¿Activar IndexNow?"}
              description={
                info.linked
                  ? "Se detendrán los avisos. Al reactivar se tomará una nueva referencia sin enviar los cambios del intervalo."
                  : "La primera lectura guarda una referencia sin envíos. Las revisiones siguientes notificarán a IndexNow las URLs nuevas, modificadas o retiradas del sitio."
              }
              action={info.linked ? "Pausar" : "Activar"}
              onConfirm={() => run(info.linked ? "disable" : "enable")}
            >
              <Button variant="outline" size="sm" disabled={busy}>
                {running && <Spinner />}
                {info.linked ? "Pausar IndexNow" : "Activar IndexNow"}
              </Button>
            </Confirm>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
