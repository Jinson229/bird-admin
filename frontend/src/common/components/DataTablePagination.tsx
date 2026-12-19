import { MoreHorizontalIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export const DEFAULT_PAGE_SIZE = 20;
export const DATA_TABLE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export type DataTablePageItem = number | 'ellipsis-left' | 'ellipsis-right';

/**
 * 计算页码窗口（首尾页与省略号）：
 * - 总页数 <= 7 时直接展示全部页码；
 * - 总页数 > 7 时固定保留首页与末页，当前页左右各保留 1 页，缺口处插入省略号占位。
 */
export function buildDataTablePageItems(page: number, totalPages: number): DataTablePageItem[] {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  const current = Math.min(Math.max(1, Math.floor(page)), safeTotal);
  if (safeTotal <= 7) {
    const pages: number[] = [];
    for (let p = 1; p <= safeTotal; p += 1) {
      pages.push(p);
    }
    return pages;
  }

  const items: DataTablePageItem[] = [1];
  const windowStart = Math.max(2, current - 1);
  const windowEnd = Math.min(safeTotal - 1, current + 1);
  if (windowStart > 2) {
    items.push('ellipsis-left');
  }
  for (let p = windowStart; p <= windowEnd; p += 1) {
    items.push(p);
  }
  if (windowEnd < safeTotal - 1) {
    items.push('ellipsis-right');
  }
  items.push(safeTotal);
  return items;
}

export interface DataTablePaginationProps {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly disabled?: boolean;
  readonly onPageChange: (page: number) => void;
  readonly onPageSizeChange: (pageSize: number) => void;
}

/**
 * 管理后台统一分页组件（封装 ui/pagination 与 ui/select 原语）：
 * - 全部文案统一为简体中文（共 N 条、第 X / Y 页、每页、条、上一页、下一页）；
 * - 多页时展示含首尾页与省略号的标准页码窗口，首尾页边界禁用对应方向按钮；
 * - 支持 10 / 20 / 50 / 100 每页条数切换（切换动作由调用方重置 page = 1）。
 */
export function DataTablePagination({
  page,
  pageSize,
  total,
  disabled = false,
  onPageChange,
  onPageSizeChange,
}: DataTablePaginationProps) {
  const { t } = useTranslation('common');
  const safePageSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(Math.max(0, total) / safePageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const isFirstPage = safePage <= 1;
  const isLastPage = safePage >= totalPages;

  const pageItems = useMemo(
    () => buildDataTablePageItems(safePage, totalPages),
    [safePage, totalPages]
  );

  const pageSizeItems = useMemo(() => {
    const items: Record<string, string> = {};
    for (const option of DATA_TABLE_PAGE_SIZE_OPTIONS) {
      items[String(option)] = String(option);
    }
    return items;
  }, []);

  const goToPage = (nextPage: number) => {
    if (disabled) {
      return;
    }
    const bounded = Math.min(Math.max(1, nextPage), totalPages);
    if (bounded !== safePage) {
      onPageChange(bounded);
    }
  };

  return (
    <div
      data-slot="data-table-pagination"
      className="flex flex-col items-center justify-between gap-2 text-sm text-muted-foreground sm:flex-row"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span>{t('pagination.summary', { total, page: safePage, totalPages })}</span>
        <div className="flex items-center gap-1.5">
          <span>{t('pagination.perPagePrefix')}</span>
          <Select
            items={pageSizeItems}
            value={String(safePageSize)}
            disabled={disabled}
            onValueChange={(val) => {
              if (typeof val !== 'string') {
                return;
              }
              const nextSize = Number(val);
              if (
                DATA_TABLE_PAGE_SIZE_OPTIONS.includes(
                  nextSize as (typeof DATA_TABLE_PAGE_SIZE_OPTIONS)[number]
                )
              ) {
                onPageSizeChange(nextSize);
              }
            }}
          >
            <SelectTrigger aria-label={t('pagination.pageSizeAria')} className="h-8 w-[68px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DATA_TABLE_PAGE_SIZE_OPTIONS.map((option) => (
                <SelectItem key={option} value={String(option)}>
                  {option}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span>{t('pagination.perPageSuffix')}</span>
        </div>
      </div>

      <Pagination aria-label={t('pagination.navAria')} className="mx-0 w-auto justify-end">
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious
              aria-label={t('pagination.previous')}
              text={t('pagination.previous')}
              href="#prev"
              aria-disabled={disabled || isFirstPage}
              tabIndex={disabled || isFirstPage ? -1 : undefined}
              className={
                disabled || isFirstPage ? 'pointer-events-none opacity-50' : undefined
              }
              onClick={(event) => {
                event.preventDefault();
                if (!isFirstPage) {
                  goToPage(safePage - 1);
                }
              }}
            />
          </PaginationItem>
          {pageItems.map((item) => {
            if (typeof item !== 'number') {
              return (
                <PaginationItem key={item}>
                  <span
                    data-slot="pagination-ellipsis"
                    className="flex size-8 items-center justify-center"
                  >
                    <MoreHorizontalIcon className="size-4" aria-hidden="true" />
                    <span className="sr-only">{t('pagination.morePages')}</span>
                  </span>
                </PaginationItem>
              );
            }
            const isActive = item === safePage;
            return (
              <PaginationItem key={item}>
                <PaginationLink
                  href={`#page-${item}`}
                  isActive={isActive}
                  aria-label={t('pagination.pageAria', { page: item })}
                  aria-disabled={disabled || undefined}
                  tabIndex={disabled ? -1 : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    if (!isActive && !disabled) {
                      onPageChange(item);
                    }
                  }}
                >
                  {item}
                </PaginationLink>
              </PaginationItem>
            );
          })}
          <PaginationItem>
            <PaginationNext
              aria-label={t('pagination.next')}
              text={t('pagination.next')}
              href="#next"
              aria-disabled={disabled || isLastPage}
              tabIndex={disabled || isLastPage ? -1 : undefined}
              className={disabled || isLastPage ? 'pointer-events-none opacity-50' : undefined}
              onClick={(event) => {
                event.preventDefault();
                if (!isLastPage) {
                  goToPage(safePage + 1);
                }
              }}
            />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  );
}
