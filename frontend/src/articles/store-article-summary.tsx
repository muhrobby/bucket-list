import { formatProgress, type StoreSummary } from "@/articles/api"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Progress, ProgressLabel } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"

export type StoreArticleSummaryProps = {
  summary: StoreSummary | null
  loading?: boolean
}

const countFormatter = new Intl.NumberFormat("id-ID")

function formatCount(value: number): string {
  return countFormatter.format(value)
}

function progressBarValue(done: number, total: number): number {
  if (total === 0) return 0
  if (done === total) return 100
  return Math.min(99.9, Math.round((done * 1000) / total) / 10)
}

export function StoreArticleSummary({
  summary,
  loading = false,
}: StoreArticleSummaryProps) {
  const { total = 0, done = 0, pending = 0, review = 0 } = summary ?? {}
  const metrics = [
    { label: "Total artikel", value: total },
    { label: "Selesai", value: done },
    { label: "Belum feedback", value: pending + review },
  ]
  const progressText = formatProgress(done, total, "0%")

  return (
    <section aria-label="Ringkasan artikel toko" aria-busy={loading || undefined}>
      <Card size="sm" className="@container/summary">
        <CardHeader className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <CardTitle>Ringkasan Artikel Toko</CardTitle>
          {summary || loading ? (
            <CardDescription>Semua batch</CardDescription>
          ) : null}
        </CardHeader>

        {summary || loading ? (
          <CardContent className="grid min-w-0 gap-3 @min-[40rem]/summary:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @min-[40rem]/summary:gap-6">
            <dl className="grid grid-cols-3 gap-2">
              {metrics.map(({ label, value }) => (
                <div key={label} className="flex min-w-0 flex-col-reverse justify-end gap-1">
                  <dt className="text-xs leading-4 text-muted-foreground">{label}</dt>
                  <dd className="text-xl leading-6 font-semibold tabular-nums wrap-anywhere">
                    {loading ? (
                      <Skeleton className="h-6 w-12 max-w-full" aria-hidden="true" />
                    ) : (
                      formatCount(value)
                    )}
                  </dd>
                </div>
              ))}
            </dl>

            <div className="flex min-w-0 flex-col gap-1.5 border-t pt-3 @min-[40rem]/summary:border-s @min-[40rem]/summary:border-t-0 @min-[40rem]/summary:ps-6 @min-[40rem]/summary:pt-0">
              {loading ? (
                <div className="flex flex-col gap-1.5" aria-hidden="true">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-2 w-full rounded-full" />
                </div>
              ) : (
                <>
                  <Progress
                    value={progressBarValue(done, total)}
                    aria-valuetext={`${progressText}, ${formatCount(done)} dari ${formatCount(total)} artikel selesai`}
                    className="items-center justify-between gap-x-2 gap-y-1.5 [&_[data-slot=progress-track]]:h-2"
                  >
                    <ProgressLabel className="text-xs">Progres feedback</ProgressLabel>
                    <span className="text-xs font-medium tabular-nums" aria-hidden="true">
                      {progressText}
                    </span>
                  </Progress>
                  {review > 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {formatCount(pending)} siap diisi · {formatCount(review)} perlu review
                    </p>
                  ) : null}
                </>
              )}
            </div>
          </CardContent>
        ) : (
          <CardContent>
            <CardDescription>Ringkasan belum tersedia</CardDescription>
          </CardContent>
        )}
      </Card>
    </section>
  )
}
