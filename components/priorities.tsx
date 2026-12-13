import { useState } from "react"
import { ChevronRight, ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { priorityLimit, type Priority } from "@/shared/priorities"
import { State } from "./urls"

const previewSize = 5

export function Priorities({ items, open }: { items: Priority[]; open: (pageId: number) => void }) {
  const [expanded, setExpanded] = useState(false)
  if (!items.length) return null
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>
          Prioridades para Google · {items.length} de {priorityLimit}
        </CardTitle>
        <CardDescription>
          Abre una URL para gestionar su prioridad. Si quieres solicitar la indexación, hazlo en Search
          Console.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {(expanded ? items : items.slice(0, previewSize)).map((item) => (
            <li key={item.pageId} className="flex flex-wrap items-center gap-2 py-2">
              <button
                type="button"
                title={item.url}
                aria-label={`Ver detalle de ${item.url}`}
                onClick={() => open(item.pageId)}
                className="flex min-w-0 flex-1 basis-24 items-center gap-1 rounded-sm text-left font-medium hover:text-primary"
              >
                <span className="truncate" dir="rtl">
                  <bdi dir="ltr">{item.url}</bdi>
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </button>
              <State status={item.status} />
              {item.inspectionResultLink && (
                <Button asChild variant="outline" size="sm">
                  <a
                    href={item.inspectionResultLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Inspeccionar ${item.url} en Search Console`}
                  >
                    <span className="hidden sm:inline">Search Console</span> <ExternalLink />
                  </a>
                </Button>
              )}
            </li>
          ))}
        </ul>
        {items.length > previewSize && (
          <Button
            className="mt-2"
            variant="outline"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Ver menos" : `Ver todas (${items.length})`}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
