import {
  CheckCircle2Icon,
  ClockIcon,
  PackageIcon,
  TrendingUpIcon,
} from "lucide-react"
import { formatProgress, type StoreSummary } from "@/articles/api"
import {
  Card,
  CardAction,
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
  if (loading) {
    return (
      <section
        aria-label="Memuat ringkasan artikel toko"
        aria-busy="true"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {[0, 1, 2, 3].map((index) => (
          <Card key={index} size="sm" aria-hidden="true">
            <CardHeader>
              <Skeleton className="h-5 w-28" />
              <CardAction>
                <Skeleton className="size-4 rounded-full" />
              </CardAction>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-4 w-36" />
              {index === 3 ? <Skeleton className="h-3 w-full rounded-full" /> : null}
            </CardContent>
          </Card>
        ))}
      </section>
    )
  }

  if (summary === null) {
    return (
      <section aria-label="Ringkasan artikel toko">
        <Card size="sm">
          <CardHeader>
            <CardTitle>Ringkasan Artikel Toko</CardTitle>
            <CardDescription>Ringkasan belum tersedia</CardDescription>
          </CardHeader>
        </Card>
      </section>
    )
  }

  const remaining = summary.pending + summary.review
  const remainingDetail =
    summary.review > 0
      ? `${formatCount(summary.pending)} siap diisi · ${formatCount(summary.review)} perlu review`
      : "Menunggu feedback"
  const progressText = formatProgress(summary.done, summary.total, "0%")
  const progressValue = progressBarValue(summary.done, summary.total)
  const progressDetail = `${formatCount(summary.done)} dari ${formatCount(summary.total)} artikel selesai`

  return (
    <section
      aria-label="Ringkasan artikel toko"
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
    >
      <Card size="sm">
        <CardHeader>
          <CardTitle>Total Artikel</CardTitle>
          <CardAction>
            <PackageIcon
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
            {formatCount(summary.total)}
          </p>
          <CardDescription>Semua batch toko</CardDescription>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Selesai</CardTitle>
          <CardAction>
            <CheckCircle2Icon
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
            {formatCount(summary.done)}
          </p>
          <CardDescription>Feedback tersimpan</CardDescription>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Belum Feedback</CardTitle>
          <CardAction>
            <ClockIcon
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-1">
          <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
            {formatCount(remaining)}
          </p>
          <CardDescription>{remainingDetail}</CardDescription>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>Progress</CardTitle>
          <CardAction>
            <TrendingUpIcon
              className="size-4 text-muted-foreground"
              aria-hidden="true"
            />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              {progressText}
            </p>
            <CardDescription>{progressDetail}</CardDescription>
          </div>
          <Progress
            value={progressValue}
            aria-valuetext={`${progressText} (${progressDetail})`}
            className="gap-1.5"
          >
            <ProgressLabel className="sr-only">
              Progres penyelesaian feedback toko
            </ProgressLabel>
          </Progress>
        </CardContent>
      </Card>
    </section>
  )
}
