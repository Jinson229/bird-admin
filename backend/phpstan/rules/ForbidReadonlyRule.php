<?php

declare(strict_types=1);

namespace PHPStanRules;

use PhpParser\Node;
use PhpParser\Node\Param;
use PhpParser\Node\Stmt\Class_;
use PhpParser\Node\Stmt\Property;
use PHPStan\Analyser\Scope;
use PHPStan\Rules\Rule;
use PHPStan\Rules\RuleErrorBuilder;

/**
 * PHPStan 规则：按项目后端铁律全面禁止 readonly class、readonly 属性及构造函数提升的 readonly 参数。
 *
 * @implements Rule<Node>
 */
final class ForbidReadonlyRule implements Rule
{
    public function getNodeType(): string
    {
        return Node::class;
    }

    public function processNode(Node $node, Scope $scope): array
    {
        if ($node instanceof Class_ && $node->isReadonly()) {
            return [
                RuleErrorBuilder::message('The `readonly` class modifier is forbidden by project policy.')
                    ->identifier('birdAdmin.forbidReadonlyClass')
                    ->build(),
            ];
        }

        if ($node instanceof Property && $node->isReadonly()) {
            return [
                RuleErrorBuilder::message('The `readonly` property modifier is forbidden by project policy.')
                    ->identifier('birdAdmin.forbidReadonlyProperty')
                    ->build(),
            ];
        }

        if ($node instanceof Param && $node->isReadonly()) {
            return [
                RuleErrorBuilder::message('The `readonly` promoted constructor property modifier is forbidden by project policy.')
                    ->identifier('birdAdmin.forbidReadonlyPromotedProperty')
                    ->build(),
            ];
        }

        return [];
    }
}
