<?php

declare(strict_types=1);

namespace Tests\Arch;

use PhpParser\Node;
use PhpParser\Node\Arg;
use PhpParser\Node\Expr\Array_;
use PhpParser\Node\Expr\Assign;
use PhpParser\Node\Expr\Exit_;
use PhpParser\Node\Expr\FuncCall;
use PhpParser\Node\Expr\MethodCall;
use PhpParser\Node\Expr\StaticCall;
use PhpParser\Node\Expr\Variable;
use PhpParser\Node\Identifier;
use PhpParser\Node\Name;
use PhpParser\Node\Param;
use PhpParser\Node\Scalar\String_;
use PhpParser\Node\Stmt\Class_;
use PhpParser\Node\Stmt\ClassMethod;
use PhpParser\Node\Stmt\Declare_;
use PhpParser\Node\Stmt\Echo_;
use PhpParser\Node\Stmt\Function_;
use PhpParser\Node\Stmt\Property;
use PhpParser\NodeTraverser;
use PhpParser\NodeVisitor\NameResolver;
use PhpParser\NodeVisitorAbstract;
use PhpParser\Parser;
use PhpParser\ParserFactory;
use PHPStanRules\DatabaseGuardPolicy;

/**
 * 基于 php-parser AST 的架构与边界静态检查器。
 * 解析真实全限定符号以拦截严格类型缺失、readonly、ORM、Controller 碰表、原始 Builder 绕过写入、
 * 常驻内存危险调用以及跨模块未声明或内部目录引用。
 */
final class AstArchitectureInspector
{
    private const array FORBIDDEN_DEBUG_FUNCTIONS = [
        'dd',
        'dump',
        'var_dump',
        'print_r',
    ];

    private const array FORBIDDEN_SUPERGLOBALS = [
        '_GET',
        '_POST',
        '_COOKIE',
        '_SESSION',
        '_SERVER',
        'GLOBALS',
    ];

    private Parser $parser;

    public function __construct()
    {
        $this->parser = (new ParserFactory())->createForHostVersion();
    }

    /**
     * @param array<string, list<string>> $moduleRequires moduleName => list<requiredModuleName>
     * @return list<string>
     */
    public function inspectCode(
        string $code,
        string $virtualPath,
        string $scope,
        array $moduleRequires = [],
    ): array {
        $ast = $this->parser->parse($code);
        if ($ast === null) {
            return [$virtualPath . ': Failed to parse PHP file.'];
        }

        $resolverTraverser = new NodeTraverser();
        $resolverTraverser->addVisitor(new NameResolver());
        $resolvedAst = $resolverTraverser->traverse($ast);

        $violations = [];
        if (!$this->hasStrictTypesDeclaration($resolvedAst)) {
            $violations[] = sprintf('%s: Missing declare(strict_types=1).', $virtualPath);
        }

        $isBaseTable = str_ends_with($virtualPath, 'app/common/database/BaseTable.php');
        $isTransactionManager = str_ends_with($virtualPath, 'app/common/database/TransactionManager.php');
        $isRuntimeCode = $scope === 'common' || $scope === 'module';
        $isCommandCode = $scope === 'command';
        $currentModule = $this->extractModuleNameFromPath($virtualPath);

        $collector = new class (
            $virtualPath,
            $scope,
            $isBaseTable,
            $isTransactionManager,
            $isRuntimeCode,
            $isCommandCode,
            $currentModule,
            $moduleRequires,
            self::FORBIDDEN_DEBUG_FUNCTIONS,
            self::FORBIDDEN_SUPERGLOBALS,
            DatabaseGuardPolicy::FORBIDDEN_BUILDER_WRITE_METHODS,
            DatabaseGuardPolicy::FORBIDDEN_TRANSACTION_METHODS,
        ) extends NodeVisitorAbstract {
            /** @var list<string> */
            public array $violations = [];

            private string $virtualPath;

            private string $scope;

            private bool $isBaseTable;

            private bool $isTransactionManager;

            private bool $isRuntimeCode;

            private bool $isCommandCode;

            private ?string $currentModule;

            /** @var array<string, list<string>> */
            private array $moduleRequires;

            /** @var list<string> */
            private array $forbiddenDebugFunctions;

            /** @var list<string> */
            private array $forbiddenSuperglobals;

            /** @var list<string> */
            private array $forbiddenBuilderWriteMethods;

            /** @var list<string> */
            private array $forbiddenTxMethods;

            private ?string $currentClassShortName = null;

            private bool $inTableClass = false;

            private bool $inControllerClass = false;

            /** @var list<array<string, 'db_connection'|'table_query'>> */
            private array $varOriginStack = [[]];

            /**
             * @param array<string, list<string>> $moduleRequires
             * @param list<string> $forbiddenDebugFunctions
             * @param list<string> $forbiddenSuperglobals
             * @param list<string> $forbiddenBuilderWriteMethods
             * @param list<string> $forbiddenTxMethods
             */
            public function __construct(
                string $virtualPath,
                string $scope,
                bool $isBaseTable,
                bool $isTransactionManager,
                bool $isRuntimeCode,
                bool $isCommandCode,
                ?string $currentModule,
                array $moduleRequires,
                array $forbiddenDebugFunctions,
                array $forbiddenSuperglobals,
                array $forbiddenBuilderWriteMethods,
                array $forbiddenTxMethods,
            ) {
                $this->virtualPath = $virtualPath;
                $this->scope = $scope;
                $this->isBaseTable = $isBaseTable;
                $this->isTransactionManager = $isTransactionManager;
                $this->isRuntimeCode = $isRuntimeCode;
                $this->isCommandCode = $isCommandCode;
                $this->currentModule = $currentModule;
                $this->moduleRequires = $moduleRequires;
                $this->forbiddenDebugFunctions = $forbiddenDebugFunctions;
                $this->forbiddenSuperglobals = $forbiddenSuperglobals;
                $this->forbiddenBuilderWriteMethods = $forbiddenBuilderWriteMethods;
                $this->forbiddenTxMethods = $forbiddenTxMethods;
            }

            public function enterNode(Node $node): null
            {
                $line = $node->getStartLine();

                if ($node instanceof ClassMethod || $node instanceof Function_) {
                    $this->varOriginStack[] = $this->extractParamOrigins($node->params);
                }

                if ($node instanceof Class_) {
                    $shortName = $node->name?->toString();
                    $this->currentClassShortName = $shortName;
                    $this->inTableClass = $shortName !== null && str_ends_with($shortName, 'Table');
                    $this->inControllerClass = $shortName !== null && str_ends_with($shortName, 'Controller');

                    if ($node->isReadonly()) {
                        $this->violations[] = sprintf('%s:%d: readonly class is forbidden.', $this->virtualPath, $line);
                    }
                }

                if ($node instanceof Property) {
                    if ($node->isReadonly()) {
                        $this->violations[] = sprintf('%s:%d: readonly property is forbidden.', $this->virtualPath, $line);
                    }
                    if ($this->inTableClass && $node->isStatic()) {
                        $this->violations[] = sprintf('%s:%d: Static property is forbidden in *Table class %s.', $this->virtualPath, $line, (string) $this->currentClassShortName);
                    }
                }

                if ($node instanceof Param && $node->isReadonly()) {
                    $this->violations[] = sprintf('%s:%d: readonly promoted constructor property is forbidden.', $this->virtualPath, $line);
                }

                if ($node instanceof Assign && $node->var instanceof Variable && is_string($node->var->name)) {
                    $this->recordAssignedVarOrigin($node->var->name, $node->expr);
                }

                if ($this->isRuntimeCode) {
                    $this->checkRuntimeSafety($node, $line);
                    $this->checkDatabaseAndTransactionRules($node, $line);
                } elseif ($this->isCommandCode) {
                    // CLI 命令豁免请求路径输出约束，但仍接受数据库写入白名单与事务门禁约束
                    $this->checkDatabaseAndTransactionRules($node, $line);
                }

                if ($node instanceof Name) {
                    $this->checkSymbolReference(ltrim($node->toString(), '\\'), $line);
                }

                return null;
            }

            public function leaveNode(Node $node): null
            {
                if ($node instanceof ClassMethod || $node instanceof Function_) {
                    if (count($this->varOriginStack) > 1) {
                        array_pop($this->varOriginStack);
                    }
                }

                if ($node instanceof Class_) {
                    $this->currentClassShortName = null;
                    $this->inTableClass = false;
                    $this->inControllerClass = false;
                }

                return null;
            }

            /**
             * @param array<int, Param> $params
             * @return array<string, 'db_connection'|'table_query'>
             */
            private function extractParamOrigins(array $params): array
            {
                $origins = [];
                foreach ($params as $param) {
                    if (!$param->var instanceof Variable || !is_string($param->var->name)) {
                        continue;
                    }
                    $type = $param->type;
                    if ($type instanceof Name) {
                        $fqcn = ltrim($type->toString(), '\\');
                        if ($fqcn === 'Illuminate\\Database\\Connection' || $fqcn === 'Illuminate\\Database\\ConnectionInterface') {
                            $origins[$param->var->name] = 'db_connection';
                        } elseif ($fqcn === 'Illuminate\\Database\\Query\\Builder') {
                            $origins[$param->var->name] = 'table_query';
                        }
                    }
                }

                return $origins;
            }

            private function recordAssignedVarOrigin(string $varName, Node\Expr $expr): void
            {
                $idx = count($this->varOriginStack) - 1;
                if ($this->isDbConnectionExpr($expr)) {
                    $this->varOriginStack[$idx][$varName] = 'db_connection';
                } elseif ($this->isTableQueryExpr($expr)) {
                    $this->varOriginStack[$idx][$varName] = 'table_query';
                }
            }

            private function currentVarOrigin(string $varName): ?string
            {
                $idx = count($this->varOriginStack) - 1;

                return $this->varOriginStack[$idx][$varName] ?? null;
            }

            private function checkRuntimeSafety(Node $node, int $line): void
            {
                if ($node instanceof Exit_) {
                    $this->violations[] = sprintf('%s:%d: exit/die is forbidden in persistent Workerman runtime.', $this->virtualPath, $line);
                }

                if ($node instanceof Echo_) {
                    $this->violations[] = sprintf('%s:%d: echo is forbidden in persistent Workerman runtime.', $this->virtualPath, $line);
                }

                if ($node instanceof FuncCall && $node->name instanceof Name) {
                    $funcName = strtolower(ltrim($node->name->toString(), '\\'));
                    if (in_array($funcName, $this->forbiddenDebugFunctions, true)) {
                        $this->violations[] = sprintf('%s:%d: Forbidden debug/output function %s().', $this->virtualPath, $line, $funcName);
                    }
                }

                if ($node instanceof Variable && is_string($node->name)) {
                    if (in_array($node->name, $this->forbiddenSuperglobals, true)) {
                        $this->violations[] = sprintf('%s:%d: Superglobal $%s is forbidden in request runtime.', $this->virtualPath, $line, $node->name);
                    }
                }
            }

            private function checkDatabaseAndTransactionRules(Node $node, int $line): void
            {
                if (!$this->isBaseTable) {
                    if ($node instanceof StaticCall && $node->class instanceof Name && $node->name instanceof Identifier) {
                        $fqcn = ltrim($node->class->toString(), '\\');
                        $method = strtolower($node->name->toString());
                        if ($fqcn === 'support\\Db' && $method === 'table') {
                            $this->violations[] = sprintf('%s:%d: Direct support\\Db::table() is forbidden outside BaseTable.', $this->virtualPath, $line);
                        }
                    }

                    if ($node instanceof MethodCall && $node->name instanceof Identifier) {
                        $method = strtolower($node->name->toString());
                        if ($method === 'table' && $this->isDbConnectionExpr($node->var)) {
                            $this->violations[] = sprintf('%s:%d: Direct Connection::table() is forbidden outside BaseTable.', $this->virtualPath, $line);
                        }
                        if (in_array($method, $this->forbiddenBuilderWriteMethods, true) && $this->isTableQueryExpr($node->var)) {
                            $this->violations[] = sprintf(
                                '%s:%d: Direct raw Builder write ->%s() bypasses BaseTable writable whitelist.',
                                $this->virtualPath,
                                $line,
                                $node->name->toString()
                            );
                        }
                        if (($method === 'select' || $method === 'addselect') && $this->isTableQueryExpr($node->var) && $this->containsWildcardSelectArg($node->args)) {
                            $this->violations[] = sprintf(
                                '%s:%d: SELECT * is forbidden; specify explicit columns.',
                                $this->virtualPath,
                                $line
                            );
                        }
                    }
                }

                if (!$this->isTransactionManager) {
                    if ($node instanceof StaticCall && $node->class instanceof Name && $node->name instanceof Identifier) {
                        $fqcn = ltrim($node->class->toString(), '\\');
                        $method = strtolower($node->name->toString());
                        if ($fqcn === 'support\\Db' && in_array($method, $this->forbiddenTxMethods, true)) {
                            $this->violations[] = sprintf(
                                '%s:%d: Direct support\\Db::%s() is forbidden outside TransactionManager.',
                                $this->virtualPath,
                                $line,
                                $node->name->toString()
                            );
                        }
                    }

                    if ($node instanceof MethodCall && $node->name instanceof Identifier) {
                        $method = strtolower($node->name->toString());
                        if (in_array($method, $this->forbiddenTxMethods, true) && $this->isDbConnectionExpr($node->var)) {
                            $this->violations[] = sprintf(
                                '%s:%d: Direct Connection::%s() is forbidden outside TransactionManager.',
                                $this->virtualPath,
                                $line,
                                $node->name->toString()
                            );
                        }
                    }
                }
            }

            /**
             * @param array<int, Arg|Node\VariadicPlaceholder> $args
             */
            private function containsWildcardSelectArg(array $args): bool
            {
                foreach ($args as $arg) {
                    if (!$arg instanceof Arg) {
                        continue;
                    }
                    if ($arg->value instanceof String_) {
                        $val = trim($arg->value->value);
                        if ($val === '*' || str_ends_with($val, '.*')) {
                            return true;
                        }
                    }
                    if ($arg->value instanceof Array_) {
                        foreach ($arg->value->items as $item) {
                            if ($item->value instanceof String_) {
                                $val = trim($item->value->value);
                                if ($val === '*' || str_ends_with($val, '.*')) {
                                    return true;
                                }
                            }
                        }
                    }
                }

                return false;
            }

            private function checkSymbolReference(string $fqcn, int $line): void
            {
                if ($fqcn === '') {
                    return;
                }

                if ($this->isRuntimeCode || $this->isCommandCode) {
                    if ($fqcn === 'support\\Model' || str_starts_with($fqcn, 'Illuminate\\Database\\Eloquent\\')) {
                        $this->violations[] = sprintf('%s:%d: Eloquent ORM reference "%s" is forbidden.', $this->virtualPath, $line, $fqcn);
                    }
                }

                if ($this->isRuntimeCode) {

                    if ($this->inControllerClass) {
                        if (
                            $fqcn === 'support\\Db'
                            || str_starts_with($fqcn, 'Illuminate\\Database\\')
                            || str_ends_with($fqcn, 'Table')
                        ) {
                            $this->violations[] = sprintf(
                                '%s:%d: Controller %s must not reference DB/Table symbol "%s".',
                                $this->virtualPath,
                                $line,
                                (string) $this->currentClassShortName,
                                $fqcn
                            );
                        }
                    }

                    if ($this->scope === 'common' && str_starts_with($fqcn, 'app\\module\\')) {
                        $this->violations[] = sprintf(
                            '%s:%d: Shared layer app\\common must not reference module symbol "%s".',
                            $this->virtualPath,
                            $line,
                            $fqcn
                        );
                    }

                    if ($this->scope === 'module' && $this->currentModule !== null && str_starts_with($fqcn, 'app\\module\\')) {
                        $parts = explode('\\', $fqcn);
                        $targetModule = $parts[2] ?? '';
                        $targetSubdir = $parts[3] ?? '';

                        if ($targetModule !== '' && $targetModule !== $this->currentModule) {
                            $allowedModules = $this->moduleRequires[$this->currentModule] ?? [];
                            if (!in_array($targetModule, $allowedModules, true)) {
                                $this->violations[] = sprintf(
                                    '%s:%d: Module "%s" references undeclared module "%s" via "%s".',
                                    $this->virtualPath,
                                    $line,
                                    $this->currentModule,
                                    $targetModule,
                                    $fqcn
                                );
                            } elseif ($targetSubdir !== 'api' && $targetSubdir !== 'event') {
                                $this->violations[] = sprintf(
                                    '%s:%d: Module "%s" may only reference api/ or event/ of "%s", forbidden symbol "%s".',
                                    $this->virtualPath,
                                    $line,
                                    $this->currentModule,
                                    $targetModule,
                                    $fqcn
                                );
                            }
                        }
                    }
                }
            }

            private function isDbConnectionExpr(Node $expr): bool
            {
                if ($expr instanceof Variable && is_string($expr->name)) {
                    return $this->currentVarOrigin($expr->name) === 'db_connection';
                }

                if ($expr instanceof StaticCall && $expr->class instanceof Name && $expr->name instanceof Identifier) {
                    $fqcn = ltrim($expr->class->toString(), '\\');
                    $method = strtolower($expr->name->toString());
                    if ($fqcn === 'support\\Db' && $method === 'connection') {
                        return true;
                    }
                    if (str_ends_with($fqcn, 'Table') && $method === 'connection') {
                        return true;
                    }
                    if ($fqcn === DatabaseGuardPolicy::TRANSACTION_MANAGER_CLASS && $method === 'resolveconnection') {
                        return true;
                    }
                }

                return false;
            }

            private function isTableQueryExpr(Node $expr): bool
            {
                $current = $expr;
                $guard = 0;
                while ($guard < 20) {
                    $guard++;
                    if ($current instanceof Variable && is_string($current->name)) {
                        return $this->currentVarOrigin($current->name) === 'table_query';
                    }
                    if ($current instanceof StaticCall && $current->class instanceof Name && $current->name instanceof Identifier) {
                        $fqcn = ltrim($current->class->toString(), '\\');
                        $method = strtolower($current->name->toString());
                        if (str_ends_with($fqcn, 'Table') && ($method === 'query' || $method === 'queryas')) {
                            return true;
                        }

                        return false;
                    }
                    if ($current instanceof MethodCall) {
                        $current = $current->var;
                        continue;
                    }

                    return false;
                }

                return false;
            }
        };

        $inspectTraverser = new NodeTraverser();
        $inspectTraverser->addVisitor($collector);
        $inspectTraverser->traverse($resolvedAst);

        return array_merge($violations, $collector->violations);
    }

    /**
     * @param array<int, Node> $ast
     */
    private function hasStrictTypesDeclaration(array $ast): bool
    {
        foreach ($ast as $stmt) {
            if (!$stmt instanceof Declare_) {
                continue;
            }
            foreach ($stmt->declares as $declare) {
                if ($declare->key->toString() === 'strict_types') {
                    return true;
                }
            }
        }

        return false;
    }

    private function extractModuleNameFromPath(string $path): ?string
    {
        $normalized = str_replace('\\', '/', $path);
        if (preg_match('#app/module/([^/]+)/#', $normalized, $matches) === 1) {
            return $matches[1];
        }

        return null;
    }
}
