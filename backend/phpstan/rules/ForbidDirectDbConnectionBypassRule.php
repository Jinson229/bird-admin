<?php

declare(strict_types=1);

namespace PHPStanRules;

use Illuminate\Database\Connection;
use Illuminate\Database\ConnectionInterface;
use PhpParser\Node;
use PhpParser\Node\Expr\MethodCall;
use PhpParser\Node\Expr\StaticCall;
use PhpParser\Node\Identifier;
use PhpParser\Node\Name;
use PHPStan\Analyser\Scope;
use PHPStan\Rules\Rule;
use PHPStan\Rules\RuleErrorBuilder;
use PHPStan\Type\ObjectType;

/**
 * PHPStan 规则：禁止在 BaseTable 外直接调用 Db/Connection::table()，禁止在 TransactionManager 外直调事务方法。
 *
 * @implements Rule<Node>
 */
final class ForbidDirectDbConnectionBypassRule implements Rule
{
    public function getNodeType(): string
    {
        return Node::class;
    }

    public function processNode(Node $node, Scope $scope): array
    {
        $className = $scope->getClassReflection()?->getName() ?? '';
        $isBaseTable = strcasecmp($className, DatabaseGuardPolicy::BASE_TABLE_CLASS) === 0;
        $isTransactionManager = strcasecmp($className, DatabaseGuardPolicy::TRANSACTION_MANAGER_CLASS) === 0;

        if ($node instanceof StaticCall && $node->class instanceof Name && $node->name instanceof Identifier) {
            $resolvedClass = $scope->resolveName($node->class);
            if (strcasecmp($resolvedClass, 'support\\Db') !== 0) {
                return [];
            }

            $method = $node->name->toString();
            $lower = strtolower($method);

            if (!$isBaseTable && in_array($lower, DatabaseGuardPolicy::FORBIDDEN_TABLE_METHODS, true)) {
                return [
                    RuleErrorBuilder::message('Direct support\\Db::table() is forbidden outside BaseTable.')
                        ->identifier('birdAdmin.forbidRawDbTable')
                        ->build(),
                ];
            }

            if (!$isTransactionManager && in_array($lower, DatabaseGuardPolicy::FORBIDDEN_TRANSACTION_METHODS, true)) {
                return [
                    RuleErrorBuilder::message(sprintf(
                        'Direct support\\Db::%s() is forbidden; use %s instead.',
                        $method,
                        DatabaseGuardPolicy::TRANSACTION_MANAGER_CLASS
                    ))
                        ->identifier('birdAdmin.forbidDirectTransaction')
                        ->build(),
                ];
            }

            return [];
        }

        if ($node instanceof MethodCall && $node->name instanceof Identifier) {
            $method = $node->name->toString();
            $lower = strtolower($method);
            $isTableCall = in_array($lower, DatabaseGuardPolicy::FORBIDDEN_TABLE_METHODS, true);
            $isTxCall = in_array($lower, DatabaseGuardPolicy::FORBIDDEN_TRANSACTION_METHODS, true);

            if (!$isTableCall && !$isTxCall) {
                return [];
            }

            $callerType = $scope->getType($node->var);
            $isConnection = (new ObjectType(Connection::class))->isSuperTypeOf($callerType)->yes()
                || (new ObjectType(ConnectionInterface::class))->isSuperTypeOf($callerType)->yes();

            // Webman Db::connection() is typed as mixed in vendor docblocks; also inspect direct Db::connection() calls
            $isDirectDbConnectionExpr = $node->var instanceof StaticCall
                && $node->var->class instanceof Name
                && $node->var->name instanceof Identifier
                && strcasecmp($scope->resolveName($node->var->class), 'support\\Db') === 0
                && strtolower($node->var->name->toString()) === 'connection';

            if (!$isConnection && !$isDirectDbConnectionExpr) {
                return [];
            }

            if ($isTableCall && !$isBaseTable) {
                return [
                    RuleErrorBuilder::message('Direct Connection::table() is forbidden outside BaseTable.')
                        ->identifier('birdAdmin.forbidRawDbTable')
                        ->build(),
                ];
            }

            if ($isTxCall && !$isTransactionManager) {
                return [
                    RuleErrorBuilder::message(sprintf(
                        'Direct Connection::%s() is forbidden; use %s instead.',
                        $method,
                        DatabaseGuardPolicy::TRANSACTION_MANAGER_CLASS
                    ))
                        ->identifier('birdAdmin.forbidDirectTransaction')
                        ->build(),
                ];
            }
        }

        return [];
    }
}
