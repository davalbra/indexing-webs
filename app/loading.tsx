import { Skeleton } from "@/components/ui/skeleton"
export default function Loading() {
  return (
    <div className="mx-auto grid max-w-7xl gap-6 px-6 py-12" role="status" aria-label="Cargando panel">
      <Skeleton className="h-14 w-72 bg-secondary" />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-28 bg-secondary" />
        ))}
      </div>
      <Skeleton className="h-80 bg-secondary" />
      <Skeleton className="h-72 bg-secondary" />
    </div>
  )
}
