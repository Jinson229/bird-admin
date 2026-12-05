<?php

declare(strict_types=1);

namespace PHPStanRules;

use Illuminate\Database\Query\Builder;
use PhpParser\Node;
use PhpParser\Node\Expr\MethodCall;
use PhpParser\Node\Identifier;
use PHPStan\Analyser\Scope;
use PHPStan\Rules\Rule;
use PHPStan\Rules\RuleErrorBuilder;
use PHPStan\Type\ObjectType;

/**
 * PHPStan 规则：禁止在 BaseTable 外通过原始 Query\Builder 直接调用写方法，强制所有写入经由可写白名单。
 *
 * @implements Rule<MethodCall>
 */
final class ForbidRawBuilderWriteRule implements Rule
{
    public function getNodeType(): string
    {
        return MethodCall::class;
    }

    public function processNode(Node $node, Scope $scope): array
    {
        if (!$node->name instanceof Identifier) {
            return [];
        }

        $methodName = $node->name->toString();
        if (!in_array(strtolower($methodName), DatabaseGuardPolicy::FORBIDDEN_BUILDER_WRITE_METHODS, true)) {
            return [];
        }

        $classReflection = $scope->getClassReflection();
        if ($classReflection !== null && strcasecmp($classReflection->getName(), DatabaseGuardPolicy::BASE_TABLE_CLASS) === 0) {
            return [];
        }

        $callerType = $scope->getType($node->var);
        $builderType = new ObjectType(Builder::class);

        if (!$builderType->isSuperTypeOf($callerType)->yes()) {
            return [];
        }

        return [
            RuleErrorBuilder::message(sprintf(
                'Direct write method Builder::%s() is forbidden outside %s. Use controlled BaseTable write methods instead.',
                $methodName,
                DatabaseGuardPolicy::BASE_TABLE_CLASS
            ))
                ->identifier('birdAdmin.forbidRawBuilderWrite')
                ->build(),
        ];
    }
}
