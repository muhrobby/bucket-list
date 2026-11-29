import type { RefObject } from "react"
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
} from "lucide-react"
import { ARTICLE_STATUS_LABELS, type ArticleStatus } from "@/articles/api"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import type { FeedbackView } from "./api"
import { feedbackResultFields } from "./presentation"

export type FeedbackResultProps = {
  feedback: FeedbackView
  articleStatus: ArticleStatus
  headingRef?: RefObject<HTMLHeadingElement | null>
}

function ResultStatusBadge({ status }: { status: ArticleStatus }) {
  if (status === "DONE") {
    return (
      <Badge variant="default">
        <CheckCircle2Icon data-icon="inline-start" aria-hidden="true" />
        {ARTICLE_STATUS_LABELS.DONE}
      </Badge>
    )
  }

  if (status === "REVIEW") {
    return (
      <Badge variant="destructive">
        <AlertTriangleIcon data-icon="inline-start" aria-hidden="true" />
        {ARTICLE_STATUS_LABELS.REVIEW}
      </Badge>
    )
  }

  return (
    <Badge variant="destructive">
      <ClockIcon data-icon="inline-start" aria-hidden="true" />
      {ARTICLE_STATUS_LABELS.PENDING}
    </Badge>
  )
}

export function FeedbackResult({
  feedback,
  articleStatus,
  headingRef,
}: FeedbackResultProps) {
  const fields = feedbackResultFields(feedback)

  return (
    <Card>
      <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <CardTitle>
            <h2
              ref={headingRef}
              tabIndex={-1}
              className="text-base font-semibold tracking-tight outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Hasil Feedback Tersimpan
            </h2>
          </CardTitle>
        </div>
        <ResultStatusBadge status={articleStatus} />
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {articleStatus === "REVIEW" ? (
          <Alert variant="destructive">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle>Perlu Review</AlertTitle>
            <AlertDescription>
              Feedback tersimpan; data perlu review melalui AppSheet.
            </AlertDescription>
          </Alert>
        ) : null}

        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {fields.map((field) => (
            <div
              key={field.label}
              className="flex flex-col gap-1 rounded-xl border p-3"
            >
              <dt className="text-xs text-muted-foreground">{field.label}</dt>
              <dd
                className={
                  field.mono
                    ? "font-mono text-sm font-medium break-words whitespace-pre-wrap"
                    : "text-sm font-medium break-words whitespace-pre-wrap"
                }
              >
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}
