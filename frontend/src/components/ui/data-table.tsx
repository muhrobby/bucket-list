import {
  createSortedRowModel,
  rowSortingFeature,
  sortFns,
  tableFeatures,
  useTable,
  type ColumnDef,
  type RowData,
  type SortingState,
} from "@tanstack/react-table"
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns,
})

export type DataTableColumn<TData extends RowData> = ColumnDef<
  typeof features,
  TData
>

type DataTableProps<TData extends RowData> = {
  data: TData[]
  columns: DataTableColumn<TData>[]
  getRowId: (row: TData) => string
  caption?: ReactNode
  columnClassNames?: Record<string, string>
  sortable?: boolean
  manualSorting?: boolean
  sorting?: SortingState
  onSortingChange?: (sorting: SortingState) => void
}

export function DataTable<TData extends RowData>({
  data,
  columns,
  getRowId,
  caption,
  columnClassNames,
  sortable = false,
  manualSorting = false,
  sorting,
  onSortingChange,
}: DataTableProps<TData>) {
  const table = useTable({
    features,
    data,
    columns,
    getRowId,
    enableSorting: sortable,
    manualSorting,
    state: sorting === undefined ? undefined : { sorting },
    onSortingChange:
      onSortingChange === undefined
        ? undefined
        : (updater) =>
            onSortingChange(
              typeof updater === "function" ? updater(sorting ?? []) : updater
            ),
  })

  return (
    <Table>
      {caption != null ? (
        <TableCaption className="sr-only">{caption}</TableCaption>
      ) : null}
      <TableHeader>
        {table.getHeaderGroups().map((group) => (
          <TableRow key={group.id}>
            {group.headers.map((header) => {
              const { column } = header
              const direction = column.getIsSorted()
              const SortIcon =
                direction === "asc"
                  ? ArrowUpIcon
                  : direction === "desc"
                    ? ArrowDownIcon
                    : ChevronsUpDownIcon
              const sortOrder = direction === "asc" ? "ascending" : "descending"

              return (
                <TableHead
                  key={header.id}
                  colSpan={header.colSpan}
                  className={columnClassNames?.[column.id]}
                  aria-sort={
                    direction && column.getSortIndex() === 0
                      ? sortOrder
                      : undefined
                  }
                >
                  {header.isPlaceholder ? null : column.getCanSort() ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="-ml-2 rounded-full"
                      onClick={column.getToggleSortingHandler()}
                    >
                      <table.FlexRender header={header} />
                      <SortIcon
                        data-icon="inline-end"
                        aria-hidden="true"
                        className={direction ? undefined : "text-muted-foreground"}
                      />
                    </Button>
                  ) : (
                    <table.FlexRender header={header} />
                  )}
                </TableHead>
              )
            })}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow key={row.id}>
            {row.getAllCells().map((cell) => (
              <TableCell
                key={cell.id}
                className={columnClassNames?.[cell.column.id]}
              >
                <table.FlexRender cell={cell} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
