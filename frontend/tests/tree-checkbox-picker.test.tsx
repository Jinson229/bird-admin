import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { TreeCheckboxPicker, type TreeCheckboxNode } from '@/modules/system/components/TreeCheckboxPicker';

const USER_ID = '9007199254740993';
const VIEW_ID = '9007199254740994';
const EDIT_ID = '9007199254740995';
const OPS_ID = '9007199254740996';
const OTHER_ID = '9007199254740997';
const nodes: TreeCheckboxNode[] = [{
  id: '1', label: '系统管理', selectable: false,
  children: [{
    id: USER_ID, label: '管理员管理', children: [
      { id: VIEW_ID, label: '查看管理员', meta: 'system:user:list', children: [] },
      { id: EDIT_ID, label: '编辑管理员', meta: 'system:user:update', children: [] },
    ],
  }],
}, { id: OPS_ID, label: '运维管理', children: [] }];

function Picker({ changed, disabled = false }: { changed: (ids: string[]) => void; disabled?: boolean }) {
  const [ids, setIds] = useState([VIEW_ID, OPS_ID, OTHER_ID]);
  return <TreeCheckboxPicker nodes={nodes} selectedIds={ids} onChange={(next) => {
    setIds(next);
    changed(next);
  }} ariaLabel="菜单权限树" cascadeChildren searchable disabled={disabled} />;
}

it('search reveals matching ancestors and keeps full-branch cascade and hidden 64-bit selections', async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  render(<Picker changed={changed} />);
  await user.click(screen.getByRole('button', { name: '全部收起' }));
  expect(screen.queryByRole('checkbox', { name: /编辑管理员/ })).not.toBeInTheDocument();
  await user.type(screen.getByRole('searchbox', { name: '搜索菜单权限树' }), 'SYSTEM:USER:UPDATE');
  expect(screen.getByText('系统管理')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: '系统管理' })).toHaveAttribute('aria-disabled', 'true');
  expect(screen.getByRole('checkbox', { name: /编辑管理员/ })).not.toBeChecked();
  expect(screen.queryByRole('checkbox', { name: /查看管理员/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('checkbox', { name: '管理员管理' }));
  expect(changed).toHaveBeenLastCalledWith([VIEW_ID, OPS_ID, OTHER_ID, USER_ID, EDIT_ID]);
  await user.clear(screen.getByRole('searchbox'));
  await user.click(screen.getByRole('button', { name: '全部展开' }));
  expect(screen.getByRole('checkbox', { name: /查看管理员/ })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: /编辑管理员/ })).toBeChecked();
  expect(screen.getByRole('checkbox', { name: '运维管理' })).toBeChecked();
  await user.click(screen.getByRole('checkbox', { name: '管理员管理' }));
  expect(changed).toHaveBeenLastCalledWith([OPS_ID, OTHER_ID]);
});

it('an empty search result never changes the selected permissions', async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  render(<Picker changed={changed} />);
  await user.type(screen.getByRole('searchbox'), '不存在的权限');
  expect(screen.getByText('未找到匹配项')).toBeInTheDocument();
  expect(screen.getByText('已选 3 项')).toBeInTheDocument();
  expect(changed).not.toHaveBeenCalled();
  await user.clear(screen.getByRole('searchbox'));
  expect(screen.getByRole('checkbox', { name: /查看管理员/ })).toBeChecked();
});

it('pending forms lock search, expansion and permission changes', async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  render(<Picker changed={changed} disabled />);
  expect(screen.getByRole('searchbox')).toBeDisabled();
  expect(screen.getByRole('button', { name: '全部展开' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '全部收起' })).toBeDisabled();
  for (const checkbox of screen.getAllByRole('checkbox')) {
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
  }
  await user.click(screen.getByRole('checkbox', { name: /编辑管理员/ }));
  expect(changed).not.toHaveBeenCalled();
});
