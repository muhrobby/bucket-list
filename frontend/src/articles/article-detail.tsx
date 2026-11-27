import { useEffect, useRef, type RefObject } from "react"
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ClockIcon,
} from "lucide-react"
import {
  ARTICLE_STATUS_LABELS,
  type ArticleDetailResponse,
  type ArticleStatus,
} from "@/articles/api"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export type ArticleDetailProps = {
  data: ArticleDetailResponse
  onBack: () => void
  headingRef?: RefObject<HTMLHeadingElement | null>
}

function DetailStatusBadge({ status }: { status: ArticleStatus }) {
  if (status === "DONE") {
    return (
      <Badge variant="default">
        <CheckCircle2Icon data-icon="inline-start" aria-hidden="true" />
        {ARTICLE_STATUS_LABELS[status]}
      </Badge>
    )
  }

  if (status === "REVIEW") {
    return (
      <Badge variant="destructive">
        <AlertTriangleIcon data-icon="inline-start" aria-hidden="true" />
        {ARTICLE_STATUS_LABELS[status]}
      </Badge>
    )
  }

  return (
    <Badge variant="secondary">
      <ClockIcon data-icon="inline-start" aria-hidden="true" />
      {ARTICLE_STATUS_LABELS[status]}
    </Badge>
  )
}

export function ArticleDetail({
  data,
  onBack,
  headingRef,
}: ArticleDetailProps) {
  const internalHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const activeHeadingRef = headingRef ?? internalHeadingRef
  const { article, lines, businessTimezone } = data

  useEffect(() => {
    activeHeadingRef.current?.focus()
  }, [article.id, activeHeadingRef])

  return (
    <section
      className="flex flex-col gap-4"
      aria-labelledby="article-detail-heading"
    >
      <div className="flex items-center justify-between gap-2">
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          onClick={onBack}
        >
          <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
          Kembali ke Daftar
        </Button>
      </div>

      {article.status === "REVIEW" ? (
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>Perlu Review</AlertTitle>
          <AlertDescription>
            Data perlu review melalui AppSheet. Status belum terkonfirmasi.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <CardTitle>
              <h1
                id="article-detail-heading"
                ref={activeHeadingRef}
                tabIndex={-1}
                className="text-lg font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="font-mono">{article.sku}</span>
                {article.skuName.trim() ? ` — ${article.skuName}` : ""}
              </h1>
            </CardTitle>
            <CardDescription>
              {article.storeName.trim()
                ? `${article.storeName} (${article.storeCode})`
                : article.storeCode}{" "}
              • {article.batch}
            </CardDescription>
          </div>
          <DetailStatusBadge status={article.status} />
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1 rounded-xl border p-3">
              <dt className="text-xs text-muted-foreground">Jumlah Invoice</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {article.invoiceCount}
              </dd>
            </div>
            <div className="flex flex-col gap-1 rounded-xl border p-3">
              <dt className="text-xs text-muted-foreground">Jumlah Kejadian</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {article.occurrenceCount}
              </dd>
            </div>
            <div className="flex flex-col gap-1 rounded-xl border p-3">
              <dt className="text-xs text-muted-foreground">
                Total Qty Incomplete
              </dt>
              <dd className="font-mono text-lg font-semibold tabular-nums">
                {article.totalQtyIncomplete}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Daftar Kejadian Incomplete</CardTitle>
          <CardDescription>
            Seluruh baris kejadian sumber untuk kelompok ini. Semua timestamp
            sumber menggunakan zona waktu {businessTimezone}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableCaption className="sr-only">
              Daftar {lines.length} kejadian incomplete untuk SKU {article.sku}{" "}
              pada {article.batch} dengan zona waktu {businessTimezone}.
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>No. Invoice</TableHead>
                <TableHead>Tanggal Invoice ({businessTimezone})</TableHead>
                <TableHead>Tanggal Incomplete ({businessTimezone})</TableHead>
                <TableHead>Channel</TableHead>
                <TableHead>Alasan</TableHead>
                <TableHead className="text-right">Qty Incomplete</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lines.map((line) => (
                <TableRow key={line.id}>
                  <TableCell className="font-mono font-medium">
                    {line.invoiceNo}
                  </TableCell>
                  <TableCell className="font-mono">{line.invoiceDate}</TableCell>
                  <TableCell className="font-mono">
                    {line.incompleteDate}
                  </TableCell>
                  <TableCell>{line.channel.trim() || "—"}</TableCell>
                  <TableCell className="min-w-44 whitespace-normal">
                    {line.reason.trim() || "—"}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {line.qtyIncomplete}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </section>
  )
}
