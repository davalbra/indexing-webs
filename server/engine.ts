import type { Inspection, Status } from "../shared/model.ts"

// El motor interpreta la respuesta externa. La cola solo persiste estados comunes
// y mensajes seguros para el panel, nunca errores sin filtrar del proveedor.
export type InspectionEngine = {
  provider: "google" | "bing"
  limits: { perMinute: number; perDay: number; batchSize?: number }
  inspect(
    property: string,
    url: string,
    signal: AbortSignal,
  ): Promise<{ status: Exclude<Status, "pending">; detail: Inspection }>
  failure(error: unknown): { error: string; stop: boolean; reconnect?: boolean; throttled?: boolean }
}
