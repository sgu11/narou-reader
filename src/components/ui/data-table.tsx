'use client';

import {
  flexRender,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type CellContext,
  type ColumnDef,
  type PaginationState,
  type SortingState,
} from '@tanstack/react-table';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/ui/cn';

declare module '@tanstack/react-table' {
  interface ColumnMeta<TData, TValue> {
    className?: string;
    renderCell?: (context: CellContext<TData, TValue>) => ReactNode;
  }
}

function headerText<TData>(columnDef: ColumnDef<TData>): string {
  return typeof columnDef.header === 'string' ? columnDef.header : 'column';
}

function ariaSortValue(sorted: false | 'asc' | 'desc') {
  if (sorted === 'asc') return 'ascending';
  if (sorted === 'desc') return 'descending';
  return 'none';
}

export interface DataTableProps<TData> {
  columns: Array<ColumnDef<TData>>;
  data: TData[];
  emptyLabel: string;
  defaultSorting?: SortingState;
  pageSize?: number;
  resetKey?: string | number;
  getRowClassName?: (row: TData) => string | undefined;
  onRowClick?: (row: TData) => void;
}

export function DataTable<TData>({
  columns,
  data,
  emptyLabel,
  defaultSorting = [],
  pageSize,
  resetKey,
  getRowClassName,
  onRowClick,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>(defaultSorting);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (prevResetKey !== resetKey) {
    setPrevResetKey(resetKey);
    setSorting(defaultSorting);
  }
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: pageSize ?? data.length,
  });
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table v8 exposes mutable getters and React Compiler is disabled.
  const table = useReactTable({
    columns,
    data,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: pageSize ? getPaginationRowModel() : undefined,
    getSortedRowModel: getSortedRowModel(),
    onPaginationChange: setPagination,
    onSortingChange: setSorting,
    state: pageSize ? { pagination, sorting } : { sorting },
  });

  useEffect(() => {
    if (!pageSize) return;
    setPagination({
      pageIndex: 0,
      pageSize,
    });
  }, [data.length, pageSize, resetKey]);

  if (data.length === 0) {
    return <p className="py-4 text-center text-xs text-muted">{emptyLabel}</p>;
  }

  return (
    <div className="space-y-2">
      <table className="w-full text-sm">
        <thead>
          {table.getHeaderGroups().map((headerGroup) => (
            <tr
              key={headerGroup.id}
              className="border-b border-border text-left text-xs text-muted"
            >
              {headerGroup.headers.map((header) => {
                const canSort = header.column.getCanSort();
                const sorted = header.column.getIsSorted();
                const sortState = ariaSortValue(sorted);
                const label = headerText(header.column.columnDef);
                return (
                  <th
                    key={header.id}
                    colSpan={header.colSpan}
                    aria-sort={canSort ? sortState : undefined}
                    className={cn('pb-2 pr-2 font-medium', header.column.columnDef.meta?.className)}
                    scope="col"
                  >
                    {header.isPlaceholder ? null : canSort ? (
                      <button
                        type="button"
                        onClick={header.column.getToggleSortingHandler()}
                        aria-label={`Sort by ${label}, currently ${sortState}`}
                        className="inline-flex items-center gap-1 text-left transition-colors hover:text-foreground"
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        <span className="text-[10px] text-muted/70" aria-hidden="true">
                          {sorted === 'asc' ? '↑' : sorted === 'desc' ? '↓' : '↕'}
                        </span>
                      </button>
                    ) : (
                      flexRender(header.column.columnDef.header, header.getContext())
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => (
            <tr
              key={row.id}
              className={cn(
                'border-b border-border/50 last:border-0',
                onRowClick ? 'cursor-pointer' : undefined,
                getRowClassName?.(row.original)
              )}
              onClick={onRowClick ? () => onRowClick(row.original) : undefined}
            >
              {row.getVisibleCells().map((cell) => (
                <td
                  key={cell.id}
                  className={cn('py-2 pr-2', cell.column.columnDef.meta?.className)}
                >
                  {cell.column.columnDef.meta?.renderCell
                    ? cell.column.columnDef.meta.renderCell(cell.getContext())
                    : flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      {pageSize && table.getPageCount() > 1 ? (
        <div className="flex items-center justify-between pt-2 text-xs text-muted">
          <span>
            {pagination.pageIndex * pagination.pageSize + 1}&ndash;
            {Math.min((pagination.pageIndex + 1) * pagination.pageSize, data.length)}
            {' of '}
            {data.length}
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
              className="rounded-sm px-2 py-1 transition-colors hover:bg-surface-strong disabled:opacity-30"
            >
              &larr;
            </button>
            <button
              type="button"
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
              className="rounded-sm px-2 py-1 transition-colors hover:bg-surface-strong disabled:opacity-30"
            >
              &rarr;
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
