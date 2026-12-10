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
            {group.headers.map((header) => (
              <TableHead key={header.id} colSpan={header.colSpan}>
                {header.isPlaceholder ? null : header.column.getCanSort() ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={header.column.getToggleSortingHandler()}
                    aria-label={`${header.column.id}: urutkan ${
                      header.column.getIsSorted() === "asc"
                        ? "menurun"
                        : "menaik"
                    }`}
                  >
                    <table.FlexRender header={header} />
                    {header.column.getIsSorted() === "asc" ? (
                      <ArrowUpIcon aria-hidden="true" />
                    ) : header.column.getIsSorted() === "desc" ? (
                      <ArrowDownIcon aria-hidden="true" />
                    ) : (
                      <ChevronsUpDownIcon
                        aria-hidden="true"
                        className="text-muted-foreground"
                      />
                    )}
                  </button>
                ) : (
                  <table.FlexRender header={header} />
                )}
              </TableHead>
            ))}
          </TableRow>
        ))}
      </TableHeader>
      <TableBody>
        {table.getRowModel().rows.map((row) => (
          <TableRow key={row.id}>
            {row.getAllCells().map((cell) => (
              <TableCell key={cell.id}>
                <table.FlexRender cell={cell} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
