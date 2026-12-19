import { zodResolver } from '@hookform/resolvers/zod';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DataTablePagination } from '@/common/components/DataTablePagination';
import { DateRangeFilter } from '@/common/components/DateRangeFilter';
import { EmptyView, ErrorView, ForbiddenView, LoadingView } from '@/common/components/StateViews';
import { useRevalidateErrorsOnLocaleChange } from '@/common/forms/useRevalidateErrorsOnLocaleChange';
import { applyLocaleChange, LOCALE_STORAGE_KEY } from '@/common/i18n';
import { I18nProvider, useLocale } from '@/common/i18n/I18nProvider';

interface DemoFormValues {
  name: string;
  email: string;
  serverField: string;
}

function DemoValidationForm({ isLocked = false }: { isLocked?: boolean }) {
  const { locale, setLocale } = useLocale();
  const schema = useMemo(
    () =>
      z.object({
        name: z
          .string()
          .trim()
          .min(2, locale === 'en-US' ? 'Name must be at least 2 characters' : '名称至少需要 2 个字符'),
        email: z
          .string()
          .trim()
          .email(locale === 'en-US' ? 'Invalid email format' : '邮箱格式不正确'),
        serverField: z.string(),
      }),
    [locale]
  );

  const {
    register,
    handleSubmit,
    trigger,
    setError,
    formState: { errors, isDirty, dirtyFields, touchedFields },
  } = useForm<DemoFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: '', email: '', serverField: '' },
  });

  useRevalidateErrorsOnLocaleChange({
    errors,
    trigger,
    disabled: isLocked,
  });

  return (
    <div>
      <form onSubmit={handleSubmit(() => {})}>
        <input aria-label="name" {...register('name')} />
        {errors.name?.message ? <p data-testid="name-err">{errors.name.message}</p> : null}

        <input aria-label="email" {...register('email')} />
        {errors.email?.message ? <p data-testid="email-err">{errors.email.message}</p> : null}

        <input aria-label="serverField" {...register('serverField')} />
        {errors.serverField?.message ? (
          <p data-testid="server-err">{errors.serverField.message}</p>
        ) : null}

        <button type="button" onClick={() => void trigger('name')}>
          validate-name
        </button>
        <button
          type="button"
          onClick={() =>
            setError('serverField', { type: 'server', message: '后端 422 原始提示' })
          }
        >
          set-server-err
        </button>
      </form>
      <div data-testid="dirty-state">
        {String(isDirty)}:{String(Boolean(dirtyFields.name))}:{String(Boolean(touchedFields.name))}
      </div>
      <button type="button" onClick={() => setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')}>
        toggle-locale
      </button>
    </div>
  );
}

describe('Common components i18n and useRevalidateErrorsOnLocaleChange', () => {
  afterEach(() => {
    window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    applyLocaleChange('zh-CN', { persist: false });
  });

  it('revalidates only existing client-side errors on locale switch, preserves input/dirty/touched, skips server errors, and respects submit lock', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="zh-CN">
        <DemoValidationForm />
      </I18nProvider>
    );

    const nameInput = screen.getByLabelText('name');
    await user.type(nameInput, 'a');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'validate-name' }));
    await user.click(screen.getByRole('button', { name: 'set-server-err' }));

    expect(await screen.findByTestId('name-err')).toHaveTextContent('名称至少需要 2 个字符');
    expect(screen.queryByTestId('email-err')).not.toBeInTheDocument();
    expect(screen.getByTestId('server-err')).toHaveTextContent('后端 422 原始提示');
    expect(screen.getByTestId('dirty-state')).toHaveTextContent('true:true:true');

    // Switch to en-US -> only errored client field ('name') updates; untouched 'email' stays clean; server error untouched; input & dirty/touched preserved
    await user.click(screen.getByRole('button', { name: 'toggle-locale' }));

    await waitFor(() => {
      expect(screen.getByTestId('name-err')).toHaveTextContent('Name must be at least 2 characters');
    });
    expect(screen.queryByTestId('email-err')).not.toBeInTheDocument();
    expect(screen.getByTestId('server-err')).toHaveTextContent('后端 422 原始提示');
    expect(nameInput).toHaveValue('a');
    expect(screen.getByTestId('dirty-state')).toHaveTextContent('true:true:true');
  });

  it('skips revalidation while submit lock is active', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="zh-CN">
        <DemoValidationForm isLocked />
      </I18nProvider>
    );

    await user.type(screen.getByLabelText('name'), 'a');
    await user.click(screen.getByRole('button', { name: 'validate-name' }));
    expect(await screen.findByTestId('name-err')).toHaveTextContent('名称至少需要 2 个字符');

    await user.click(screen.getByRole('button', { name: 'toggle-locale' }));
    expect(screen.getByTestId('name-err')).toHaveTextContent('名称至少需要 2 个字符');
  });

  it('renders StateViews, DataTablePagination, and DateRangeFilter in English and preserves selected date range across locale switch', async () => {
    const user = userEvent.setup();

    function Harness() {
      const { locale, setLocale } = useLocale();
      const { t } = useTranslation('common');
      const [range, setRange] = useState({
        start: '2026-12-01T00:00:00',
        end: '2026-12-05T23:59:59',
      });

      return (
        <div>
          <span data-testid="loc">{locale}</span>
          <button type="button" onClick={() => setLocale('en-US')}>
            switch-en
          </button>
          <LoadingView />
          <EmptyView />
          <ErrorView onRetry={() => {}} />
          <ForbiddenView permission="system:user:list" />
          <DataTablePagination
            page={1}
            pageSize={20}
            total={45}
            onPageChange={() => {}}
            onPageSizeChange={() => {}}
          />
          <DateRangeFilter
            startValue={range.start}
            endValue={range.end}
            onChange={(next) => setRange({ start: next.start, end: next.end })}
          />
          <span data-testid="cancel-label">{t('actions.cancel')}</span>
        </div>
      );
    }

    render(
      <I18nProvider initialLocale="zh-CN">
        <Harness />
      </I18nProvider>
    );

    expect(screen.getByText('共 45 条，第 1 / 3 页')).toBeInTheDocument();
    expect(screen.getByText('2026-12-01 00:00:00 ~ 2026-12-05 23:59:59')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'switch-en' }));

    expect(screen.getByText('Loading...')).toBeInTheDocument();
    expect(screen.getByText('No Data')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText('403 Access Denied')).toBeInTheDocument();
    expect(screen.getByText('Total 45, Page 1 / 3')).toBeInTheDocument();
    // Preserves selected date range values
    expect(screen.getByText('2026-12-01 00:00:00 ~ 2026-12-05 23:59:59')).toBeInTheDocument();

    // Open DateRangeFilter popover -> presets and calendar caption in English
    await user.click(screen.getByRole('button', { name: /Date and time range/ }));
    expect(await screen.findByRole('button', { name: 'Last 7 Days' })).toBeInTheDocument();
    expect(screen.getByText(/December 2026/)).toBeInTheDocument();
  });
});
