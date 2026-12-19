import { Check, Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useLocale } from './I18nProvider';
import type { SupportedLocale } from './types';

export interface LanguageSwitcherProps {
  readonly className?: string;
}

const LANGUAGE_ITEMS: readonly { readonly value: SupportedLocale; readonly labelKey: string }[] = [
  { value: 'zh-CN', labelKey: 'language.zhCN' },
  { value: 'en-US', labelKey: 'language.enUS' },
];

/**
 * 公共语言切换下拉组件（基于 shadcn/ui DropdownMenu + Button 原语）：
 * 统一挂载于后台顶栏右侧与公开登录页右上角，列出「简体中文」与「English」并标识当前选中态。
 */
export function LanguageSwitcher({ className }: LanguageSwitcherProps) {
  const { locale, setLocale } = useLocale();
  const { t } = useTranslation('common');

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-slot="language-switcher"
            aria-label={t('language.switchLabel')}
            className={className}
          />
        }
      >
        <Languages className="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {LANGUAGE_ITEMS.map((item) => {
          const isSelected = locale === item.value;
          return (
            <DropdownMenuItem
              key={item.value}
              aria-checked={isSelected}
              onClick={() => {
                if (!isSelected) {
                  setLocale(item.value);
                }
              }}
            >
              <span className="flex-1">{t(item.labelKey)}</span>
              {isSelected ? <Check className="ml-2 size-4" aria-hidden="true" /> : null}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
