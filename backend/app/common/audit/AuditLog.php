<?php

declare(strict_types=1);

namespace app\common\audit;

use Attribute;
use ReflectionClass;
use ReflectionMethod;

/**
 * PHP 8.5 原生操作审计注解（支持方法级与类级声明，严格遵循“方法级 > 类级 > 写操作默认兜底”优先级）。
 * 在 Worker 启动期由 ModuleRegistry::registerRoutes() 一次性预解析并冻结，请求热路径零重复反射开销。
 */
#[Attribute(Attribute::TARGET_METHOD | Attribute::TARGET_CLASS)]
final class AuditLog
{
    private string $action;

    private bool $enabled;

    private bool $recordQuery;

    private bool $recordBody;

    /** @var list<string> */
    private array $redactFields;

    /**
     * @param list<string> $redactFields 除全局默认敏感字段外，本接口额外需要掩码的字段名列表
     */
    public function __construct(
        string $action = '',
        bool $enabled = true,
        bool $recordQuery = true,
        bool $recordBody = true,
        array $redactFields = [],
    ) {
        $this->action = trim($action);
        $this->enabled = $enabled;
        $this->recordQuery = $recordQuery;
        $this->recordBody = $recordBody;

        $cleaned = [];
        foreach ($redactFields as $field) {
            $trimmed = trim($field);
            if ($trimmed !== '') {
                $cleaned[] = $trimmed;
            }
        }
        $this->redactFields = array_values(array_unique($cleaned));
    }

    public function action(): string
    {
        return $this->action;
    }

    public function isEnabled(): bool
    {
        return $this->enabled;
    }

    public function shouldRecordQuery(): bool
    {
        return $this->recordQuery;
    }

    public function shouldRecordBody(): bool
    {
        return $this->recordBody;
    }

    /**
     * @return list<string>
     */
    public function redactFields(): array
    {
        return $this->redactFields;
    }

    /**
     * 通过 PHP 原生反射按“方法级 > 类级”解析控制器方法上的 #[AuditLog] 注解；均未声明返回 null。
     */
    public static function resolveFromReflection(string $controllerClass, string $actionMethod): ?self
    {
        if ($controllerClass === '' || $actionMethod === '' || !class_exists($controllerClass)) {
            return null;
        }

        if (method_exists($controllerClass, $actionMethod)) {
            $methodRef = new ReflectionMethod($controllerClass, $actionMethod);
            $methodAttrs = $methodRef->getAttributes(self::class);
            if ($methodAttrs !== []) {
                return $methodAttrs[0]->newInstance();
            }
        }

        $classRef = new ReflectionClass($controllerClass);
        $classAttrs = $classRef->getAttributes(self::class);
        if ($classAttrs !== []) {
            return $classAttrs[0]->newInstance();
        }

        return null;
    }
}
