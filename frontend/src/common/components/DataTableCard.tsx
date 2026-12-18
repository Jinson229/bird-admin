import type { ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';

export interface DataTableCardProps {
  /** 筛选表单与右侧操作按钮区 */
  readonly toolbar: ReactNode;
  /** 可选工具栏下方内联校验提示（如日志页日期范围错误） */
  readonly alert?: ReactNode;
  /** 列表异步状态（与 TanStack Query 显式映射） */
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly isEmpty: boolean;
  /** 状态视图插槽（复用 LoadingView / ErrorView / EmptyView） */
  readonly loadingView: ReactNode;
  readonly errorView: ReactNode;
  readonly emptyView: ReactNode;
  /** 可选底部翻页插槽（分页列表传 DataTablePagination，树表不传） */
  readonly pagination?: ReactNode;
  /** 表格内容（<Table>...</Table>） */
  readonly children: ReactNode;
}

/**
 * 管理后台统一数据表格骨架：
 * - 固定 Card + CardContent 16px 上下内边距（不在已含纵向留白的 CardContent 上叠加 pt-6）；
 * - 显式工具栏、校验提示、加载/错误/空态分发与可选底部翻页插槽；
 * - 表格包裹容器统一 rounded-lg border 外框与固定标准密度样式（表头轻底色与统一单元格内边距），
 *   横向滚动完全交由 Table 原语自带的 table-container 负责。
 */
export function DataTableCard({
  toolbar,
  alert,
  isPending,
  isError,
  isEmpty,
  loadingView,
  errorView,
  emptyView,
  pagination,
  children,
}: DataTableCardProps) {
  return (
    <Card>
      <CardContent className="space-y-4">
        {toolbar}
        {alert}
        {isPending ? (
          loadingView
        ) : isError ? (
          errorView
        ) : isEmpty ? (
          emptyView
        ) : (
          <>
            <div
              data-slot="data-table-container"
              className="overflow-hidden rounded-lg border [&_thead]:bg-muted/40 [&_th]:h-10 [&_th]:px-3 [&_th]:text-sm [&_th]:font-semibold [&_th]:text-foreground [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle"
            >
              {children}
            </div>
            {pagination}
          </>
        )}
      </CardContent>
    </Card>
  );
}
