import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';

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
}

function collectBranchIds(node: TreeCheckboxNode): string[] {
  const ids = node.selectable === false ? [] : [node.id];
  for (const child of node.children) {
    ids.push(...collectBranchIds(child));
  }
  return ids;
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
  emptyText = '暂无可选项',
  ariaLabel,
}: TreeCheckboxPickerProps) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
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
      const hasChildren = node.children.length > 0;
      const isCollapsed = collapsedIds.has(node.id);
      const isChecked = selectedSet.has(node.id);
      const checkboxId = `tree-cb-${ariaLabel}-${node.id}`;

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
                aria-label={isCollapsed ? `展开 ${node.label}` : `收起 ${node.label}`}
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
            <label htmlFor={checkboxId} className="flex flex-1 cursor-pointer items-center gap-2 select-none">
              <span>{node.label}</span>
              {node.meta ? (
                <span className="font-mono text-xs text-muted-foreground">{node.meta}</span>
              ) : null}
            </label>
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
        {emptyText}
      </div>
    );
  }

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="max-h-52 overflow-y-auto rounded-md border p-2"
    >
      {renderBranch(nodes, 0)}
    </div>
  );
}
