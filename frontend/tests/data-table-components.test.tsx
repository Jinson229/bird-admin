import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataTableCard } from '@/common/components/DataTableCard';
import {
  buildDataTablePageItems,
  DATA_TABLE_PAGE_SIZE_OPTIONS,
  DataTablePagination,
} from '@/common/components/DataTablePagination';

describe('DataTablePagination & DataTableCard', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('buildDataTablePageItems exposes first/last pages with ellipsis windows for long page counts', () => {
    expect(buildDataTablePageItems(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(buildDataTablePageItems(7, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(buildDataTablePageItems(1, 10)).toEqual([1, 2, 'ellipsis-right', 10]);
    expect(buildDataTablePageItems(2, 10)).toEqual([1, 2, 3, 'ellipsis-right', 10]);
    expect(buildDataTablePageItems(5, 10)).toEqual([1, 'ellipsis-left', 4, 5, 6, 'ellipsis-right', 10]);
    expect(buildDataTablePageItems(9, 10)).toEqual([1, 'ellipsis-left', 8, 9, 10]);
    expect(buildDataTablePageItems(10, 10)).toEqual([1, 'ellipsis-left', 9, 10]);
    // 越界页码被收敛到合法范围
    expect(buildDataTablePageItems(99, 10)).toEqual([1, 'ellipsis-left', 9, 10]);
    expect(buildDataTablePageItems(0, 3)).toEqual([1, 2, 3]);
  });

  it('renders simplified Chinese pagination copy, ellipsis items and boundary-disabled navigation', () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();

    render(
      <DataTablePagination
        page={1}
        pageSize={20}
        total={200}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    );

    expect(screen.getByText('共 200 条，第 1 / 10 页')).toBeInTheDocument();
    expect(screen.getByText('每页')).toBeInTheDocument();
    expect(screen.getByText('条')).toBeInTheDocument();
    expect(screen.queryByText('Previous')).not.toBeInTheDocument();
    expect(screen.queryByText('Next')).not.toBeInTheDocument();

    const prev = screen.getByRole('button', { name: '上一页' });
    const next = screen.getByRole('button', { name: '下一页' });
    expect(prev).toHaveAttribute('aria-disabled', 'true');
    expect(next).not.toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(prev);
    expect(onPageChange).not.toHaveBeenCalled();

    // 首页窗口：1、2、省略号、10
    expect(screen.getByRole('button', { name: '第 1 页' })).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('button', { name: '第 2 页' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '第 10 页' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '分页导航' })).toBeInTheDocument();
    expect(screen.queryByText('More pages')).not.toBeInTheDocument();
    expect(screen.getAllByText('更多页码')).toHaveLength(1);

    fireEvent.click(next);
    expect(onPageChange).toHaveBeenCalledWith(2);

    fireEvent.click(screen.getByRole('button', { name: '第 10 页' }));
    expect(onPageChange).toHaveBeenCalledWith(10);
  });

  it('disables next navigation on the last page and ignores disabled pagination interactions', () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();

    render(
      <DataTablePagination
        page={3}
        pageSize={20}
        total={60}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    );
    const next = screen.getByRole('button', { name: '下一页' });
    expect(next).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(next);
    expect(onPageChange).not.toHaveBeenCalled();

    cleanup();
    render(
      <DataTablePagination
        page={2}
        pageSize={20}
        total={95}
        disabled
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '第 3 页' }));
    fireEvent.click(screen.getByRole('button', { name: '上一页' }));
    expect(onPageChange).not.toHaveBeenCalled();
  });

  it('offers 10/20/50/100 page size options and reports switch requests', async () => {
    const user = userEvent.setup();
    const onPageSizeChange = vi.fn();

    render(
      <DataTablePagination
        page={2}
        pageSize={20}
        total={95}
        onPageChange={vi.fn()}
        onPageSizeChange={onPageSizeChange}
      />
    );

    expect(DATA_TABLE_PAGE_SIZE_OPTIONS).toEqual([10, 20, 50, 100]);
    const pageSizeSelect = screen.getByRole('combobox', { name: '每页条数' });
    expect(pageSizeSelect).toHaveTextContent('20');
    await user.click(pageSizeSelect);

    for (const size of ['10', '20', '50', '100']) {
      expect(await screen.findByRole('option', { name: size })).toBeInTheDocument();
    }
    await user.click(screen.getByRole('option', { name: '50' }));
    expect(onPageSizeChange).toHaveBeenCalledWith(50);
  });

  it('DataTableCard renders toolbar and alert for all states, switches state views, and avoids redundant pt-6 padding', () => {
    const baseProps = {
      toolbar: <div data-testid="toolbar">toolbar</div>,
      alert: <div role="alert">bad range</div>,
      loadingView: <div data-testid="loading">loading</div>,
      errorView: <div data-testid="error">error</div>,
      emptyView: <div data-testid="empty">empty</div>,
      children: <div data-testid="table">table</div>,
      pagination: <div data-testid="pagination">pagination</div>,
    };

    const { rerender } = render(
      <DataTableCard {...baseProps} isPending isError={false} isEmpty={false} />
    );
    expect(screen.getByTestId('toolbar')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('bad range');
    expect(screen.getByTestId('loading')).toBeInTheDocument();
    expect(screen.queryByTestId('table')).not.toBeInTheDocument();

    const content = document.querySelector('[data-slot="card-content"]');
    expect(content).not.toBeNull();
    expect(content?.className).toContain('space-y-4');
    expect(content?.className).not.toContain('pt-6');

    rerender(<DataTableCard {...baseProps} isPending={false} isError isEmpty={false} />);
    expect(screen.getByTestId('error')).toBeInTheDocument();
    expect(screen.queryByTestId('table')).not.toBeInTheDocument();

    rerender(<DataTableCard {...baseProps} isPending={false} isError={false} isEmpty />);
    expect(screen.getByTestId('empty')).toBeInTheDocument();
    expect(screen.queryByTestId('table')).not.toBeInTheDocument();

    rerender(<DataTableCard {...baseProps} isPending={false} isError={false} isEmpty={false} />);
    expect(screen.getByTestId('table')).toBeInTheDocument();
    expect(screen.getByTestId('pagination')).toBeInTheDocument();
    const container = document.querySelector('[data-slot="data-table-container"]');
    expect(container).not.toBeNull();
    expect(container?.className).toContain('rounded-lg');
    expect(container?.className).toContain('border');
    expect(container?.className).toContain('[&_thead]:bg-muted/40');
    expect(container?.className).toContain('[&_th]:text-sm');
    expect(container?.className).toContain('[&_th]:font-semibold');
    expect(container?.className).toContain('[&_th]:text-foreground');
    expect(container?.className).not.toContain('[&_th]:text-xs');
  });
});
