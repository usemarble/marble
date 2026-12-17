"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@marble/ui/components/table";
import { cn } from "@marble/ui/lib/utils";
import {
  flexRender,
  getCoreRowModel,
  type OnChangeFn,
  type PaginationState,
  type Row,
  type RowSelectionState,
  type SortingState,
  useReactTable,
} from "@tanstack/react-table";
import { useParams, useRouter } from "next/navigation";
import {
  type MouseEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { DataTablePagination } from "@/components/ui/data-table-pagination";
import { useMediaActions } from "@/hooks/use-media-actions";
import type { PendingUpload } from "@/lib/media/upload-queue";
import { useMediaPageFilters } from "@/lib/search-params";
import type { Media, MediaQueryKey, MediaSort } from "@/types/media";
import { isMediaSort } from "@/utils/media";
import { DeleteMediaModal } from "./delete-modal";
import { getMediaColumns } from "./media-columns";
import { MediaEmptyState } from "./media-gallery";
import { MediaTableToolbar } from "./media-table-toolbar";
import { PendingUploadRow } from "./pending-upload";

interface MediaDataTableProps {
  disabled?: boolean;
  hasAnyMedia: boolean;
  isUploading?: boolean;
  media: Media[];
  mediaQueryKey: MediaQueryKey;
  onUpload?: (files: File[]) => void;
  /** Files still uploading or that failed, shown after `uploadedIds`. */
  pendingUploads?: PendingUpload[];
  /** Media in `media` that finished uploading in this session, listed first. */
  uploadedIds?: ReadonlySet<string>;
  onDismissUpload?: (id: string) => void;
  /** Called with the ids of deleted media. */
  onDeleted?: (ids: string[]) => void;
  pageCount: number;
  totalCount: number;
}

const NO_UPLOADS: PendingUpload[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

function sortToSortingState(sort: MediaSort): SortingState {
  const [id, direction] = sort.split("_");
  return [{ id: id ?? "createdAt", desc: direction === "desc" }];
}

function sortingStateToSort(sorting: SortingState): MediaSort {
  const [firstSort] = sorting;
  if (!firstSort) {
    return "createdAt_desc";
  }

  const nextSort = `${firstSort.id}_${firstSort.desc ? "desc" : "asc"}`;
  return isMediaSort(nextSort) ? nextSort : "createdAt_desc";
}

export function MediaDataTable({
  disabled = false,
  hasAnyMedia,
  isUploading = false,
  media,
  mediaQueryKey,
  onUpload,
  pendingUploads = NO_UPLOADS,
  uploadedIds = NO_IDS,
  onDismissUpload,
  onDeleted,
  pageCount,
  totalCount,
}: MediaDataTableProps) {
  const params = useParams<{ workspace: string }>();
  const router = useRouter();
  const [{ page, perPage, search, sort, type }, setSearchParams] =
    useMediaPageFilters();
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [mediaToDelete, setMediaToDelete] = useState<Media[]>([]);
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const { handleDeleteComplete, handleBulkDeleteComplete } =
    useMediaActions(mediaQueryKey);

  const requestDelete = useCallback((item: Media) => {
    setMediaToDelete([item]);
    setShowDeleteModal(true);
  }, []);

  const columns = useMemo(
    () =>
      getMediaColumns({
        onDelete: requestDelete,
      }),
    [requestDelete]
  );

  const pagination = useMemo<PaginationState>(
    () => ({
      pageIndex: Math.max(0, page - 1),
      pageSize: perPage,
    }),
    [page, perPage]
  );

  const sorting = useMemo(() => sortToSortingState(sort), [sort]);

  const onPaginationChange: OnChangeFn<PaginationState> = (updaterOrValue) => {
    const nextPagination =
      typeof updaterOrValue === "function"
        ? updaterOrValue(pagination)
        : updaterOrValue;

    setSearchParams({
      page: nextPagination.pageIndex + 1,
      perPage: nextPagination.pageSize,
    });
  };

  const onSortingChange: OnChangeFn<SortingState> = (updaterOrValue) => {
    const nextSorting =
      typeof updaterOrValue === "function"
        ? updaterOrValue(sorting)
        : updaterOrValue;

    setSearchParams({
      page: 1,
      sort: sortingStateToSort(nextSorting),
    });
  };

  const table = useReactTable({
    data: media,
    columns,
    pageCount,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => row.id,
    manualFiltering: true,
    manualPagination: true,
    manualSorting: true,
    onPaginationChange,
    onRowSelectionChange: setRowSelection,
    onSortingChange,
    state: {
      pagination,
      rowSelection,
      sorting,
    },
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset row selection whenever the server-backed table query changes
  useEffect(() => {
    setRowSelection({});
  }, [page, perPage, search, sort, type]);

  const selectedMedia = useMemo(
    () => media.filter((item) => rowSelection[item.id]),
    [media, rowSelection]
  );

  const onDeleteComplete = useCallback(
    (ids: string[]) => {
      if (ids.length === 1 && ids[0]) {
        handleDeleteComplete(ids[0]);
      } else {
        handleBulkDeleteComplete(ids);
      }
      onDeleted?.(ids);
      setRowSelection({});
    },
    [handleBulkDeleteComplete, handleDeleteComplete, onDeleted]
  );

  const handleBulkDelete = useCallback(() => {
    setMediaToDelete(selectedMedia);
    setShowDeleteModal(true);
  }, [selectedMedia]);

  const openMediaDetail = useCallback(
    (item: Media) => {
      router.push(`/${params.workspace}/media/${item.id}`);
    },
    [params.workspace, router]
  );

  const tableRows = table.getRowModel().rows;
  const visibleColumnIds = table
    .getVisibleLeafColumns()
    .map((column) => column.id);
  // Finished uploads lead the list, so pending files sit right under them and
  // each one turns into its saved row in place.
  let leadingUploadedCount = 0;
  while (
    leadingUploadedCount < tableRows.length &&
    uploadedIds.has(tableRows[leadingUploadedCount]?.id ?? "")
  ) {
    leadingUploadedCount += 1;
  }

  const renderRow = (row: Row<Media>) => (
    <TableRow
      className="cursor-pointer border-0 bg-background hover:bg-background/80 data-[state=selected]:bg-background"
      data-state={row.getIsSelected() && "selected"}
      key={row.id}
      onClick={(event) => {
        if (shouldIgnoreRowClick(event)) {
          return;
        }
        openMediaDetail(row.original);
      }}
    >
      {row.getVisibleCells().map((cell) => (
        <TableCell
          className={getCellClassName(cell.column.id)}
          data-no-row-click={
            cell.column.id === "select" || cell.column.id === "actions"
              ? true
              : undefined
          }
          key={cell.id}
          {...(cell.column.id === "actions" && {
            "data-actions-cell": "true",
            onClick: (event: MouseEvent) => event.stopPropagation(),
          })}
        >
          {flexRender(cell.column.columnDef.cell, cell.getContext())}
        </TableCell>
      ))}
    </TableRow>
  );

  if (!hasAnyMedia) {
    return (
      <>
        <div className="grid h-full place-content-center text-center">
          <MediaEmptyState
            isUploading={isUploading}
            message="Media you upload in this workspace will appear here."
            onUpload={onUpload}
          />
        </div>
        <DeleteMediaModal
          isOpen={showDeleteModal}
          mediaToDelete={mediaToDelete}
          onDeleteComplete={onDeleteComplete}
          setIsOpen={setShowDeleteModal}
        />
      </>
    );
  }

  return (
    <>
      <div className="flex flex-col gap-4">
        <MediaTableToolbar
          disabled={disabled}
          isUploading={isUploading}
          onBulkDelete={handleBulkDelete}
          onUpload={onUpload}
          selectedCount={selectedMedia.length}
          table={table}
        />
        <div
          className={cn(
            "flex flex-col gap-3 transition-opacity duration-150",
            disabled && "pointer-events-none opacity-50"
          )}
        >
          <div className="overflow-hidden rounded-[20px] bg-surface p-1 [&_[data-slot=table-container]]:overflow-x-auto [&_[data-slot=table-container]]:overflow-y-hidden">
            <Table className="-mb-1 h-fit border-separate border-spacing-y-1">
              <TableHeader>
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow
                    className="border-0 text-[13px] hover:bg-transparent"
                    key={headerGroup.id}
                  >
                    {headerGroup.headers.map((header) => (
                      <TableHead
                        className={getHeaderClassName(header.column.id)}
                        key={header.id}
                      >
                        {header.isPlaceholder
                          ? null
                          : flexRender(
                              header.column.columnDef.header,
                              header.getContext()
                            )}
                      </TableHead>
                    ))}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {tableRows.length || pendingUploads.length ? (
                  <>
                    {tableRows.slice(0, leadingUploadedCount).map(renderRow)}
                    {pendingUploads.map((upload) => (
                      <PendingUploadRow
                        cellClassName={getCellClassName}
                        columnIds={visibleColumnIds}
                        key={upload.id}
                        onDismiss={(id) => onDismissUpload?.(id)}
                        upload={upload}
                      />
                    ))}
                    {tableRows.slice(leadingUploadedCount).map(renderRow)}
                  </>
                ) : (
                  <TableRow className="border-0 bg-background">
                    <TableCell
                      className="h-28 rounded-[14px] text-center text-muted-foreground text-sm"
                      colSpan={columns.length}
                    >
                      No media found. Try adjusting your filters.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <div>
            <DataTablePagination
              canNextPage={pagination.pageIndex + 1 < pageCount}
              canPreviousPage={pagination.pageIndex > 0}
              mediaCount={media.length}
              onPageChange={(pageIndex) => {
                setSearchParams({ page: pageIndex + 1 });
              }}
              pageCount={pageCount}
              pageIndex={pagination.pageIndex}
              rowCount={media.length}
              selectedCount={selectedMedia.length}
              totalCount={totalCount}
            />
          </div>
        </div>
      </div>
      <DeleteMediaModal
        isOpen={showDeleteModal}
        mediaToDelete={mediaToDelete}
        onDeleteComplete={onDeleteComplete}
        setIsOpen={setShowDeleteModal}
      />
    </>
  );
}

function shouldIgnoreRowClick(event: MouseEvent) {
  const target = event.target;
  return (
    target instanceof HTMLElement &&
    Boolean(
      target.closest(
        "button, a, input, textarea, select, [data-no-row-click], [role='button'], [role='checkbox'], [role='menuitem']"
      )
    )
  );
}

function getHeaderClassName(columnId: string) {
  switch (columnId) {
    case "select":
      return "w-10 px-3";
    case "alt":
      return "hidden px-3 text-muted-foreground lg:table-cell";
    case "createdAt":
      return "hidden px-3 text-muted-foreground md:table-cell";
    case "details":
    case "references":
      return "hidden px-3 text-muted-foreground 2xl:table-cell";
    case "actions":
      return "sr-only w-12 px-3 text-right text-muted-foreground";
    default:
      return "px-3 text-muted-foreground";
  }
}

function getCellClassName(columnId: string) {
  switch (columnId) {
    case "select":
      return "rounded-l-[14px] px-3 py-2";
    case "alt":
      return "hidden max-w-72 px-3 py-2 lg:table-cell";
    case "createdAt":
      return "hidden px-3 py-2 md:table-cell";
    case "details":
    case "references":
      return "hidden px-3 py-2 2xl:table-cell";
    case "actions":
      return "rounded-r-[14px] px-3 py-2";
    default:
      return "px-3 py-2";
  }
}
