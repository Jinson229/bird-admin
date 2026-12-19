import { cn } from 'cn';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ClearableInput } from '@/common/components/ClearableInput';
import { registerModuleLocales } from '@/common/i18n';
import enUSSystem from '../locales/en-US';
import zhCNSystem from '../locales/zh-CN';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';

registerModuleLocales([
  { name: 'system', locales: { 'zh-CN': zhCNSystem, 'en-US': enUSSystem } },
]);

export interface TreeCheckboxNode {
  id: string;
  label: string;
  selectable?: boolean;
  meta?: string | null;
  children: readonly TreeCheckboxNode[];
}

export interface TreeCheckboxPickerProps {
  nodes: readonly TreeCheckboxNode[];
  selectedIds: readonly string[];
  onChange: (nextIds: string[]) => void;
  disabled?: boolean;
  /** 开启后勾选/取消父节点同步级联勾选/取消其所有子孙节点（菜单权限树适用，部门树可选关闭）。 */
  cascadeChildren?: boolean;
  emptyText?: string;
  ariaLabel: string;
  searchable?: boolean;
  className?: string;
  scrollAreaClassName?: string;
}

function collectBranchIds(node: TreeCheckboxNode): string[] {
  const ids = node.selectable === false ? [] : [node.id];
  for (const child of node.children) {
    ids.push(...collectBranchIds(child));
  }
  return ids;
}

function collectExpandableIds(nodes: readonly TreeCheckboxNode[]): string[] {
  return nodes.flatMap((node) => node.children.length > 0
    ? [node.id, ...collectExpandableIds(node.children)]
    : []);
}

function findVisibleIds(nodes: readonly TreeCheckboxNode[], query: string): Set<string> {
  const visible = new Set<string>();
  const visit = (node: TreeCheckboxNode, ancestorMatches: boolean): boolean => {
    const matches = ancestorMatches || `${node.label} ${node.meta ?? ''}`.toLocaleLowerCase().includes(query);
    let childMatches = false;
    for (const child of node.children) {
      childMatches = visit(child, matches) || childMatches;
    }
    if (matches || childMatches) {
      visible.add(node.id);
      return true;
    }
    return false;
  };
  for (const node of nodes) {
    visit(node, false);
  }
  return visible;
}

/**
 * 通用树形多选组件（基于官方 Base UI Checkbox 原语）：
 * 支持任意层级展开/收起、可选父子级联勾选，所有节点 ID 严格保持十进制字符串以防 64 位精度丢失。
 */
export function TreeCheckboxPicker({
  nodes,
  selectedIds,
  onChange,
  disabled = false,
  cascadeChildren = false,
  emptyText,
  ariaLabel,
  searchable = false,
  className,
  scrollAreaClassName,
}: TreeCheckboxPickerProps) {
  const { t } = useTranslation('system');
  const instanceId = useId();
  const resolvedEmptyText = emptyText ?? t('treePicker.empty');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [search, setSearch] = useState('');
  const query = searchable ? search.trim().toLocaleLowerCase() : '';
  const visibleIds = useMemo(() => query ? findVisibleIds(nodes, query) : null, [nodes, query]);
  const selectedSet = new Set(selectedIds);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleToggleNode = (node: TreeCheckboxNode, checked: boolean) => {
    const next = new Set(selectedIds);
    const affected = cascadeChildren ? collectBranchIds(node) : [node.id];
    for (const id of affected) {
      if (checked) {
        next.add(id);
      } else {
        next.delete(id);
      }
    }
    onChange(Array.from(next));
  };

  const renderBranch = (list: readonly TreeCheckboxNode[], depth: number) =>
    list.map((node) => {
      if (visibleIds && !visibleIds.has(node.id)) {
        return null;
      }
      const hasChildren = node.children.length > 0;
      const isCollapsed = !query && collapsedIds.has(node.id);
      const isChecked = selectedSet.has(node.id);
      const checkboxId = `tree-cb-${instanceId}-${node.id}`;

      return (
        <div key={node.id}>
          <div
            className="flex items-center gap-1.5 rounded px-1.5 py-1 text-sm hover:bg-muted/60"
            style={{ paddingLeft: `${String(depth * 18 + 6)}px` }}
          >
            {hasChildren ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={
                  isCollapsed
                    ? t('treePicker.expandNode', { label: node.label })
                    : t('treePicker.collapseNode', { label: node.label })
                }
                aria-expanded={!isCollapsed}
                disabled={disabled || Boolean(query)}
                onClick={() => toggleCollapse(node.id)}
              >
                {isCollapsed ? (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                )}
              </Button>
            ) : (
              <span className="inline-block w-6 shrink-0" aria-hidden="true" />
            )}

            <Checkbox
              id={checkboxId}
              checked={isChecked}
              disabled={disabled || node.selectable === false}
              onCheckedChange={(val) => handleToggleNode(node, Boolean(val))}
            />
            <Label
              htmlFor={checkboxId}
              className="min-w-0 flex-1 cursor-pointer flex-wrap gap-x-2 gap-y-0.5 font-normal"
            >
              <span className="break-words">{node.label}</span>
              {node.meta ? (
                <span className="break-all font-mono text-xs text-muted-foreground">{node.meta}</span>
              ) : null}
            </Label>
          </div>
          {hasChildren && !isCollapsed ? renderBranch(node.children, depth + 1) : null}
        </div>
      );
    });

  if (nodes.length === 0) {
    return (
      <div
        role="group"
        aria-label={ariaLabel}
        className="rounded-md border border-dashed p-3 text-center text-xs text-muted-foreground"
      >
        {resolvedEmptyText}
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn('flex min-h-0 flex-col gap-2', className)}
    >
      {searchable ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <ClearableInput
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label={t('treePicker.searchAria', {
              label: ariaLabel,
              defaultValue: `搜索${ariaLabel}`,
            })}
            placeholder={t('treePicker.searchPlaceholder')}
            clearLabel={t('treePicker.clearSearch')}
            wrapperClassName="w-auto min-w-32 flex-1"
            disabled={disabled}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || Boolean(query)}
            onClick={() => setCollapsedIds(new Set())}
          >
            {t('treePicker.expandAll')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || Boolean(query)}
            onClick={() => setCollapsedIds(new Set(collectExpandableIds(nodes)))}
          >
            {t('treePicker.collapseAll')}
          </Button>
          <span className="text-xs text-muted-foreground">
            {t('treePicker.selectedCount', { count: selectedIds.length })}
          </span>
        </div>
      ) : null}
      <div className={cn('min-h-0 overflow-auto rounded-md border p-2', scrollAreaClassName ?? 'max-h-52')}>
        {visibleIds?.size === 0 ? (
          <p className="p-3 text-center text-sm text-muted-foreground">{t('treePicker.noMatch')}</p>
        ) : (
          renderBranch(nodes, 0)
        )}
      </div>
    </div>
  );
}
