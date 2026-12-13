"use client"
import { Button } from "@/components/ui/button"
import { Alert, AlertTitle, AlertDescription } from "@/components/reui/alert"

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="mx-auto grid max-w-lg gap-4 px-6 pt-20">
      <Alert variant="destructive">
        <AlertTitle>No se pudo cargar el panel</AlertTitle>
        <AlertDescription>
          Comprueba que la base esté disponible y que hayas ejecutado la migración.
        </AlertDescription>
      </Alert>
      <Button onClick={() => reset()}>Reintentar</Button>
    </main>
  )
}
