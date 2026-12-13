import { maxRequestBytes, timeZone } from "@/shared/model"

export async function post<T>(action: string, data: unknown = {}, signal?: AbortSignal): Promise<T> {
  const body = JSON.stringify(data)
  if (action === "import" && new Blob([body]).size > maxRequestBytes)
    throw new Error("La solicitud supera los 4 MB. Reduce la lista o indica la dirección del sitemap.")
  const response = await fetch("/api/" + action, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body,
  })
  if (response.status === 401) window.location.replace("/")
  const result = await response.json().catch(() => null)
  if (!response.ok || result === null)
    throw new Error(result?.error || "No se pudo completar la solicitud. Vuelve a intentarlo.")
  return result
}

export function errorText(error: unknown) {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "No hay conexión con el servidor. Vuelve a intentarlo."
}

export const num = (value: number) => value.toLocaleString("es-EC")
export function date(value: string | null, time = true) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Sin datos"
  return new Date(value).toLocaleString("es-EC", {
    timeZone,
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(time ? { hour: "2-digit", minute: "2-digit", hour12: false } : {}),
  })
}
