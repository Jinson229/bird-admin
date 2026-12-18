import { zodResolver } from '@hookform/resolvers/zod';
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ClearableInput } from '@/common/components/ClearableInput';
import { ClearableTextarea } from '@/common/components/ClearableTextarea';

interface FormValues {
  username: string;
  note: string;
}

describe('ClearableInput & ClearableTextarea', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows an in-field clear button for any non-empty value including spaces, clears to empty string, refocuses input and never submits the form', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const onClear = vi.fn();

    render(
      <form onSubmit={onSubmit}>
        <ClearableInput aria-label="昵称" defaultValue="   " clearLabel="清除昵称" onClear={onClear} />
      </form>
    );

    const input = screen.getByLabelText('昵称') as HTMLInputElement;
    const clearButton = screen.getByRole('button', { name: '清除昵称' });
    expect(clearButton).toHaveAttribute('type', 'button');
    // 居中与按压态不得与 Button 原语的 active:translate-y-px 冲突造成突兀下滑
    expect(clearButton.className).toContain('inset-y-0');
    expect(clearButton.className).toContain('my-auto');
    expect(clearButton.className).not.toContain('-translate-y-1/2');
    expect(clearButton.className).not.toContain('translate-y-px');
    expect(input.className).toContain('pr-7');
    expect(document.querySelector('[data-slot="clearable-input"]')).not.toBeNull();

    fireEvent.click(clearButton);

    expect(input.value).toBe('');
    expect(input.className).not.toContain('pr-7');
    expect(document.activeElement).toBe(input);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '清除昵称' })).not.toBeInTheDocument();
  });

  it('supports text/email/tel/search/password types, hides the native search cancel icon and keeps password masked after clear', () => {
    const { rerender } = render(
      <form>
        <ClearableInput aria-label="搜索" type="search" value="abc" onChange={() => {}} />
        <ClearableInput aria-label="密码" type="password" value="secret" onChange={() => {}} />
        <ClearableInput aria-label="邮箱" type="email" value="a@b.com" onChange={() => {}} />
        <ClearableInput aria-label="电话" type="tel" value="138" onChange={() => {}} />
        <ClearableInput aria-label="文本" type="text" value="hello" onChange={() => {}} />
      </form>
    );

    const search = screen.getByLabelText('搜索');
    expect(search.className).toContain('[&::-webkit-search-cancel-button]:hidden');
    expect(search.className).toContain('[&::-webkit-search-decoration]:hidden');
    expect(screen.getAllByRole('button')).toHaveLength(5);

    rerender(
      <form>
        <ClearableInput aria-label="密码" type="password" value="secret" onChange={() => {}} />
      </form>
    );
    expect(screen.getByLabelText('密码')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: '清除输入' }));
    expect(screen.getByLabelText('密码')).toHaveAttribute('type', 'password');
  });

  it('does not render clear button when empty, disabled, readOnly or allowClear is false', () => {
    render(
      <form>
        <ClearableInput aria-label="空值" value="" onChange={() => {}} />
        <ClearableInput aria-label="禁用" value="x" disabled onChange={() => {}} />
        <ClearableInput aria-label="只读" value="x" readOnly onChange={() => {}} />
        <ClearableInput aria-label="关闭清除" value="x" allowClear={false} onChange={() => {}} />
      </form>
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('prevents blur before clicking the clear button via mousedown preventDefault', () => {
    const onBlur = vi.fn();
    render(
      <form>
        <ClearableInput aria-label="防失焦" defaultValue="abc" onBlur={onBlur} />
      </form>
    );
    const input = screen.getByLabelText('防失焦');
    input.focus();
    const clearButton = screen.getByRole('button', { name: '清除输入' });
    const mouseDownEvent = createEvent.mouseDown(clearButton);
    fireEvent(clearButton, mouseDownEvent);
    expect(mouseDownEvent.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('synchronizes with react-hook-form register() and submits cleared empty string', async () => {
    let submitted: FormValues | null = null;

    function Harness() {
      const { register, handleSubmit } = useForm<FormValues>({
        defaultValues: { username: '', note: '' },
      });
      return (
        <form
          onSubmit={handleSubmit((values) => {
            submitted = values;
          })}
        >
          <ClearableInput aria-label="用户名" clearLabel="清除用户名" {...register('username')} />
          <button type="submit">提交</button>
        </form>
      );
    }

    render(<Harness />);
    const input = screen.getByLabelText('用户名') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'admin' } });
    expect(input.value).toBe('admin');
    expect(screen.getByRole('button', { name: '清除用户名' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '清除用户名' }));
    expect(input.value).toBe('');
    expect(screen.queryByRole('button', { name: '清除用户名' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '提交' }));
    await waitFor(() => expect(submitted).toEqual({ username: '', note: '' }));
  });

  it('blocks submit with Zod schema error when a required field is cleared via clear button', async () => {
    const onSubmit = vi.fn();
    const schema = z.object({ nickname: z.string().trim().min(1, '请输入昵称') });

    function Harness() {
      const {
        register,
        handleSubmit,
        formState: { errors },
      } = useForm<{ nickname: string }>({
        resolver: zodResolver(schema),
        defaultValues: { nickname: 'alice' },
      });
      return (
        <form onSubmit={handleSubmit(onSubmit)} noValidate>
          <ClearableInput
            aria-label="必填昵称"
            clearLabel="清除必填昵称"
            {...register('nickname')}
          />
          {errors.nickname ? <p role="alert">{errors.nickname.message}</p> : null}
          <button type="submit">保存</button>
        </form>
      );
    }

    render(<Harness />);
    const input = screen.getByLabelText('必填昵称') as HTMLInputElement;
    expect(input.value).toBe('alice');
    expect(screen.getByRole('button', { name: '清除必填昵称' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '清除必填昵称' }));
    expect(input.value).toBe('');
    expect(screen.queryByRole('button', { name: '清除必填昵称' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('请输入昵称');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('keeps clear button visibility in sync with programmatic RHF Controller reset() and setValue()', async () => {
    const user = userEvent.setup();

    function Harness() {
      const { control, reset, setValue } = useForm<FormValues>({
        defaultValues: { username: 'alice', note: '' },
      });
      return (
        <form>
          <Controller
            control={control}
            name="username"
            render={({ field }) => (
              <ClearableInput
                {...field}
                aria-label="受控用户名"
                clearLabel="清除受控用户名"
                value={field.value}
              />
            )}
          />
          <button type="button" onClick={() => reset({ username: '', note: '' })}>
            重置为空
          </button>
          <button type="button" onClick={() => reset({ username: 'bob', note: '' })}>
            重置有值
          </button>
          <button type="button" onClick={() => setValue('username', 'carol')}>
            设置值
          </button>
        </form>
      );
    }

    render(<Harness />);
    expect(screen.getByRole('button', { name: '清除受控用户名' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重置为空' }));
    expect(screen.queryByRole('button', { name: '清除受控用户名' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '重置有值' }));
    expect(screen.getByRole('button', { name: '清除受控用户名' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '设置值' }));
    fireEvent.click(screen.getByRole('button', { name: '清除受控用户名' }));
    expect((screen.getByLabelText('受控用户名') as HTMLInputElement).value).toBe('');
  });

  it('ClearableTextarea positions clear button top-right, clears multiline value, refocuses and keeps parent form state in sync', () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());

    function Harness() {
      const [value, setValue] = useState('第一行\n第二行');
      return (
        <form onSubmit={onSubmit}>
          <ClearableTextarea
            aria-label="自我简介"
            clearLabel="清除自我简介"
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
          <span data-testid="counter">{value.length} / 255</span>
        </form>
      );
    }

    render(<Harness />);
    const textarea = screen.getByLabelText('自我简介') as HTMLTextAreaElement;
    const clearButton = screen.getByRole('button', { name: '清除自我简介' });
    expect(clearButton.className).toContain('top-1.5');
    expect(clearButton.className).toContain('right-1.5');
    expect(clearButton.className).not.toContain('translate-y-px');
    expect(textarea.className).toContain('pr-7');
    expect(screen.getByTestId('counter')).toHaveTextContent('7 / 255');

    fireEvent.click(clearButton);
    expect(textarea.value).toBe('');
    expect(document.activeElement).toBe(textarea);
    expect(screen.getByTestId('counter')).toHaveTextContent('0 / 255');
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '清除自我简介' })).not.toBeInTheDocument();
  });

  it('ClearableTextarea respects disabled/readOnly/allowClear and forwards refs', () => {
    function Harness() {
      const ref = useRef<HTMLTextAreaElement | null>(null);
      return (
        <>
          <ClearableTextarea aria-label="备注" ref={ref} defaultValue="abc" />
          <button type="button" onClick={() => ref.current?.focus()}>
            聚焦文本域
          </button>
        </>
      );
    }
    const { rerender } = render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '聚焦文本域' }));
    expect(document.activeElement).toBe(screen.getByLabelText('备注'));

    rerender(
      <div>
        <ClearableTextarea aria-label="禁用文本域" value="x" disabled />
        <ClearableTextarea aria-label="只读文本域" value="x" readOnly />
        <ClearableTextarea aria-label="无清除文本域" value="x" allowClear={false} />
      </div>
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
