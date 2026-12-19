<?php

declare(strict_types=1);

namespace app\module\system\service;

use app\common\auth\AuthContext;
use app\common\database\TransactionManager;
use app\common\event\EventBus;
use app\common\exception\AuthException;
use app\common\exception\NotFoundException;
use app\common\exception\TooManyRequestsException;
use app\common\exception\ValidationException;
use app\common\http\JsonSerializer;
use app\common\http\RequestId;
use app\common\i18n\Translator;
use app\common\sse\SseNotifier;
use app\module\system\enum\UserStatus;
use app\module\system\event\AdminLoggedOutEvent;
use app\module\system\event\AdminLoginFailedEvent;
use app\module\system\event\AdminLoginSucceededEvent;
use app\module\system\table\DeptTable;
use app\module\system\table\RoleTable;
use app\module\system\table\UserRoleTable;
use app\module\system\table\UserTable;
use DateTimeImmutable;
use DateTimeZone;
use support\Container;
use support\Log;
use Throwable;
use Webman\Config;

/**
 * 管理员认证与会话管理服务（无状态）。
 * 负责登录核验、行锁/版本双复核令牌签发、当前会话查询（含部门名称、真实权限、5 档数据范围与可见导航树）、
 * 单端登出、行锁保护的个人改密强一致全量吊销以及非阻断认证事件派发。
 *
 * @phpstan-import-type NormalizedDataScope from RbacResolver
 * @phpstan-import-type RoleSummaryRow from RoleTable
 * @phpstan-import-type ActiveSessionItem from RedisSessionStore
 * @phpstan-type AuthUserPayload array{
 *     id: int,
 *     username: string,
 *     nickname: string,
 *     email: string|null,
 *     phone: string|null,
 *     dept_id: int|null,
 *     dept_name: string|null,
 *     status: int,
 *     is_super_admin: bool,
 *     permissions: list<string>,
 *     data_scope: NormalizedDataScope,
 *     menus: list<array<string, mixed>>,
 *     last_login_at: string|null
 * }
 * @phpstan-type ProfilePayload array{
 *     id: int,
 *     username: string,
 *     nickname: string,
 *     email: string|null,
 *     phone: string|null,
 *     remark: string,
 *     dept_id: int|null,
 *     dept_name: string|null,
 *     status: int,
 *     is_super_admin: bool,
 *     roles: list<RoleSummaryRow>,
 *     data_scope: NormalizedDataScope,
 *     last_login_at: string|null,
 *     last_login_ip: string|null,
 *     created_at: string|null,
 *     updated_at: string|null
 * }
 */
final class AuthService
{
    private ?RedisSessionStore $sessionStore;

    private ?LoginRateLimiter $rateLimiter;

    private ?EventBus $eventBus;

    private ?MenuService $menuService;

    private ?RbacResolver $rbacResolver;

    private ?SseNotifier $sseNotifier;

    public function __construct(
        ?RedisSessionStore $sessionStore = null,
        ?LoginRateLimiter $rateLimiter = null,
        ?EventBus $eventBus = null,
        ?MenuService $menuService = null,
        ?RbacResolver $rbacResolver = null,
        ?SseNotifier $sseNotifier = null,
    ) {
        $this->sessionStore = $sessionStore;
        $this->rateLimiter = $rateLimiter;
        $this->eventBus = $eventBus;
        $this->menuService = $menuService;
        $this->rbacResolver = $rbacResolver;
        $this->sseNotifier = $sseNotifier;
    }

    /**
     * 校验登录凭证并签发有状态 Bearer Token。
     * 通过事务内行锁核验 + 令牌签发前后两次数据库权威版本复核，彻底阻断并发改密/禁用/强退签发窗口。
     *
     * @return array{
     *     access_token: string,
     *     token_type: 'Bearer',
     *     expires_in: int,
     *     user: AuthUserPayload
     * }
     */
    public function login(
        string $username,
        string $password,
        string $clientIp,
        string $userAgent,
    ): array {
        $limiter = $this->resolveRateLimiter();
        $store = $this->resolveSessionStore();
        $normalizedUsername = strtolower(trim($username));

        try {
            $limiter->assertNotLocked($normalizedUsername, $clientIp);
        } catch (TooManyRequestsException $e) {
            $this->dispatchNonBlockingEvent(new AdminLoginFailedEvent(
                $normalizedUsername,
                'rate_limited',
                $clientIp,
                $userAgent,
                RequestId::current(),
                $this->nowIso8601()
            ));

            throw $e;
        }

        $row = UserTable::findByUsernameForAuth($normalizedUsername);
        if ($row === null) {
            $limiter->recordFailure($normalizedUsername, $clientIp);
            $this->dispatchNonBlockingEvent(new AdminLoginFailedEvent(
                $normalizedUsername,
                'invalid_credentials',
                $clientIp,
                $userAgent,
                RequestId::current(),
                $this->nowIso8601()
            ));

            throw new AuthException(Translator::trans('auth.invalid_credentials', [], 'system'));
        }

        $status = (int) ($row[UserTable::STATUS] ?? UserStatus::DISABLED->value);
        $verifiedPasswordHash = (string) ($row[UserTable::PASSWORD_HASH] ?? '');
        if ($status !== UserStatus::ENABLED->value) {
            $limiter->recordFailure($normalizedUsername, $clientIp);
            $this->dispatchNonBlockingEvent(new AdminLoginFailedEvent(
                $normalizedUsername,
                'account_disabled',
                $clientIp,
                $userAgent,
                RequestId::current(),
                $this->nowIso8601()
            ));

            throw new AuthException(Translator::trans('auth.invalid_credentials', [], 'system'));
        }

        if ($verifiedPasswordHash === '' || !password_verify($password, $verifiedPasswordHash)) {
            $limiter->recordFailure($normalizedUsername, $clientIp);
            $this->dispatchNonBlockingEvent(new AdminLoginFailedEvent(
                $normalizedUsername,
                'invalid_credentials',
                $clientIp,
                $userAgent,
                RequestId::current(),
                $this->nowIso8601()
            ));

            throw new AuthException(Translator::trans('auth.invalid_credentials', [], 'system'));
        }

        $userId = (int) $row[UserTable::ID];
        $expectedVersion = (int) ($row[UserTable::SESSION_VERSION] ?? 1);
        $now = $this->nowDateTime();
        $nowDb = $now->format('Y-m-d H:i:s');
        $nowIso = $now->format(DateTimeImmutable::ATOM);
        $requestId = RequestId::current();
        $updated = TransactionManager::run(static function () use (
            $userId,
            $expectedVersion,
            $verifiedPasswordHash,
            $nowDb,
            $clientIp,
        ): bool {
            // 在排他行锁下重新核对启用态、会话版本与已验证密码哈希，避免同秒同 IP 误判与并发覆盖
            $lockedRow = UserTable::findByIdForUpdate($userId);
            if (
                $lockedRow === null
                || (int) ($lockedRow[UserTable::STATUS] ?? 0) !== UserStatus::ENABLED->value
                || (int) ($lockedRow[UserTable::SESSION_VERSION] ?? 0) !== $expectedVersion
                || (string) ($lockedRow[UserTable::PASSWORD_HASH] ?? '') !== $verifiedPasswordHash
            ) {
                return false;
            }

            $affected = UserTable::updateLoginIfVersionMatches(
                $userId,
                $expectedVersion,
                $nowDb,
                $clientIp
            );

            return $affected === 1;
        });

        if (!$updated) {
            $this->dispatchNonBlockingEvent(new AdminLoginFailedEvent(
                $normalizedUsername,
                'session_version_conflict',
                $clientIp,
                $userAgent,
                $requestId,
                $nowIso
            ));

            throw new AuthException(Translator::trans('auth.invalid_credentials', [], 'system'));
        }

        // 签发前复核数据库权威版本与状态，阻断 DB 提交后到签发前的并发踢人/改密/禁用
        if (!$this->isAuthoritativeVersionUnchanged($userId, $expectedVersion)) {
            $this->dispatchNonBlockingEvent(new AdminLoginFailedEvent(
                $normalizedUsername,
                'session_version_conflict',
                $clientIp,
                $userAgent,
                $requestId,
                $nowIso
            ));

            throw new AuthException(Translator::trans('auth.invalid_credentials', [], 'system'));
        }

        $issued = $store->issueToken($userId, $expectedVersion, $clientIp, $userAgent);

        try {
            $userPayload = $this->resolveRbacResolver()->withStableUserContext(
                $userId,
                function (array $latestRow, array $context) use ($userId, $issued): array {
                    $auth = new AuthContext($userId, $context['permissions'], $context['data_scope'], $context['is_super_admin'], $issued['token_hash']);

                    return $this->assembleAuthUserPayload(UserTable::normalizeRow($latestRow), $auth);
                },
                $store,
                $expectedVersion
            );
        } catch (Throwable $e) {
            $store->revokeSingleToken($issued['token_hash'], $userId);
            $this->dispatchNonBlockingEvent(new AdminLoginFailedEvent(
                $normalizedUsername,
                'authorization_conflict',
                $clientIp,
                $userAgent,
                $requestId,
                $nowIso
            ));
            throw $e;
        }
        $limiter->clear($normalizedUsername, $clientIp);

        // 数据库提交、令牌签发与二次版本复核全部通过后再非阻断派发登录成功事件，避免并发拒签产生冗余成功事件
        $this->dispatchNonBlockingEvent(new AdminLoginSucceededEvent(
            $userId,
            $normalizedUsername,
            $clientIp,
            $userAgent,
            $requestId,
            $nowIso
        ));

        // 为本次新签发令牌登记一次性短 TTL 登录欢迎通知（按当前登录请求语言生成），前端建立 SSE 连接后自动接收并消费即焚
        $displayName = trim($userPayload['nickname']);
        if ($displayName === '') {
            $displayName = $userPayload['username'];
        }
        $this->resolveSseNotifier()->queuePendingForToken($issued['token_hash'], [
            'level' => 'success',
            'title' => Translator::trans('auth.welcome_title', [], 'system'),
            'content' => Translator::trans('auth.welcome_content', ['name' => $displayName], 'system'),
            'category' => Translator::trans('auth.welcome_category', [], 'system'),
            'duration_ms' => 4000,
        ]);

        return [
            'access_token' => $issued['token'],
            'token_type' => 'Bearer',
            'expires_in' => $issued['expires_in'],
            'user' => $userPayload,
        ];
    }

    /**
     * 获取当前登录管理员脱敏资料、归属部门名称、权限集合与可见动态导航菜单树（与登录响应 user 字段保持完全一致）。
     *
     * @return AuthUserPayload
     */
    public function me(AuthContext $authContext): array
    {
        $userId = (int) $authContext->userId();
        $store = null;
        $expectedVersion = null;
        if ($authContext->tokenHash() !== null) {
            $store = $this->resolveSessionStore();
            $token = $store->getTokenPayload($authContext->tokenHash());
            if ($token === null || $token['user_id'] !== $userId) {
                throw new AuthException(Translator::trans('auth.invalid_or_expired_token', [], 'system'));
            }
            $expectedVersion = $token['session_version'];
        }

        return $this->resolveRbacResolver()->withStableUserContext(
            $userId,
            function (array $row, array $context) use ($userId, $authContext): array {
                $auth = new AuthContext($userId, $context['permissions'], $context['data_scope'], $context['is_super_admin'], $authContext->tokenHash());

                return $this->assembleAuthUserPayload(UserTable::normalizeRow($row), $auth);
            },
            $store,
            $expectedVersion
        );
    }

    /**
     * 获取当前登录管理员的完整脱敏个人资料与归属概览（含启用态角色、数据范围、自我简介与最近登录 IP）。
     *
     * @return ProfilePayload
     */
    public function profile(AuthContext $authContext): array
    {
        $userId = (int) $authContext->userId();
        $store = null;
        $expectedVersion = null;
        if ($authContext->tokenHash() !== null) {
            $store = $this->resolveSessionStore();
            $token = $store->getTokenPayload($authContext->tokenHash());
            if ($token === null || $token['user_id'] !== $userId) {
                throw new AuthException(Translator::trans('auth.invalid_or_expired_token', [], 'system'));
            }
            $expectedVersion = $token['session_version'];
        }

        return $this->resolveRbacResolver()->withStableUserContext(
            $userId,
            function (array $row, array $context) use ($userId): array {
                $normalized = UserTable::normalizeRow($row);
                $deptName = null;
                if ($normalized['dept_id'] !== null) {
                    $deptNames = DeptTable::findNamesByIds([$normalized['dept_id']]);
                    $deptName = $deptNames[$normalized['dept_id']] ?? null;
                }

                $enabledRoles = [];
                $roleIds = UserRoleTable::findRoleIdsByUserId($userId);
                if ($roleIds !== []) {
                    $summaries = RoleTable::findSummariesByIds($roleIds);
                    foreach ($summaries as $summary) {
                        if ($summary['status'] === UserStatus::ENABLED->value) {
                            $enabledRoles[] = $summary;
                        }
                    }
                }

                $dataScope = RbacResolver::normalizeDataScope(
                    $context['data_scope'],
                    $normalized['is_super_admin']
                );

                return [
                    'id' => $normalized['id'],
                    'username' => $normalized['username'],
                    'nickname' => $normalized['nickname'],
                    'email' => $normalized['email'],
                    'phone' => $normalized['phone'],
                    'remark' => $normalized['remark'],
                    'dept_id' => $normalized['dept_id'],
                    'dept_name' => $deptName,
                    'status' => $normalized['status'],
                    'is_super_admin' => $normalized['is_super_admin'],
                    'roles' => $enabledRoles,
                    'data_scope' => $dataScope,
                    'last_login_at' => $normalized['last_login_at'],
                    'last_login_ip' => $normalized['last_login_ip'],
                    'created_at' => $normalized['created_at'],
                    'updated_at' => $normalized['updated_at'],
                ];
            },
            $store,
            $expectedVersion
        );
    }

    /**
     * 在排他行锁事务内自助更新当前登录管理员基础资料（仅写白名单，不递增 session_version）。
     *
     * @param array{
     *     nickname: string,
     *     has_email: bool,
     *     email: string|null,
     *     has_phone: bool,
     *     phone: string|null,
     *     has_remark: bool,
     *     remark: string
     * } $validated
     * @return ProfilePayload
     */
    public function updateProfile(AuthContext $authContext, array $validated): array
    {
        $userId = (int) $authContext->userId();
        $expectedVersion = null;
        if ($authContext->tokenHash() !== null) {
            $token = $this->resolveSessionStore()->getTokenPayload($authContext->tokenHash());
            if ($token === null || $token['user_id'] !== $userId) {
                throw new AuthException(Translator::trans('auth.invalid_or_expired_token', [], 'system'));
            }
            $expectedVersion = $token['session_version'];
        }

        $nowDb = $this->nowDateTime()->format('Y-m-d H:i:s');
        $updateData = [
            UserTable::NICKNAME => $validated['nickname'],
            UserTable::UPDATED_AT => $nowDb,
        ];
        if ($validated['has_email']) {
            $updateData[UserTable::EMAIL] = $validated['email'];
        }
        if ($validated['has_phone']) {
            $updateData[UserTable::PHONE] = $validated['phone'];
        }
        if ($validated['has_remark']) {
            $updateData[UserTable::REMARK] = $validated['remark'];
        }

        TransactionManager::run(static function () use ($userId, $expectedVersion, $updateData): void {
            $lockedRow = UserTable::findByIdForUpdate($userId);
            if ($lockedRow === null) {
                throw new AuthException(Translator::trans('auth.account_not_found', [], 'system'));
            }

            if ((int) ($lockedRow[UserTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                throw new AuthException(Translator::trans('auth.account_disabled', [], 'system'));
            }

            if ($expectedVersion !== null && (int) ($lockedRow[UserTable::SESSION_VERSION] ?? 0) !== $expectedVersion) {
                throw new AuthException(Translator::trans('auth.session_revoked', [], 'system'));
            }

            $affected = UserTable::updateProfile($userId, $updateData);
            if ($affected !== 1) {
                throw new AuthException(Translator::trans('auth.account_state_changed', [], 'system'));
            }
        });

        return $this->profile($authContext);
    }

    /**
     * 查询当前账号所有仍在有效期内且会话版本匹配的在线设备列表。
     *
     * @return array{items: list<ActiveSessionItem>}
     */
    public function listSessions(AuthContext $authContext): array
    {
        $userId = (int) $authContext->userId();
        $activeVersion = $this->resolveAuthoritativeSessionVersion($authContext);
        $items = $this->resolveSessionStore()->listActiveSessions(
            $userId,
            $activeVersion,
            $authContext->tokenHash()
        );

        return ['items' => $items];
    }

    /**
     * 下线当前账号的其他单个在线设备；当前设备返 422，不存在或非本人会话返 404。
     */
    public function revokeSession(AuthContext $authContext, string $sessionId): void
    {
        $userId = (int) $authContext->userId();
        $activeVersion = $this->resolveAuthoritativeSessionVersion($authContext);
        $revokedTokenHash = $this->resolveSessionStore()->revokeSessionByIdReturningHash(
            $userId,
            $activeVersion,
            $sessionId,
            $authContext->tokenHash()
        );

        if ($revokedTokenHash === null) {
            throw new NotFoundException(Translator::trans('auth.online_session_not_found', [], 'system'));
        }

        $this->resolveSseNotifier()->revokeTokenSessions([$revokedTokenHash], 'session_revoked');
    }

    /**
     * 批量下线当前账号除当前设备外的全部在线会话并保留当前会话不变。
     *
     * @return array{revoked_count: int}
     */
    public function revokeOtherSessions(AuthContext $authContext): array
    {
        $userId = (int) $authContext->userId();
        $activeVersion = $this->resolveAuthoritativeSessionVersion($authContext);
        $result = $this->resolveSessionStore()->revokeOtherSessionsWithHashes(
            $userId,
            $activeVersion,
            $authContext->tokenHash()
        );

        if ($result['token_hashes'] !== []) {
            $this->resolveSseNotifier()->revokeTokenSessions($result['token_hashes'], 'session_revoked');
        }

        return ['revoked_count' => $result['revoked_count']];
    }

    /**
     * 精准吊销当前请求所用单端令牌，并派发非阻断登出事件。
     */
    public function logout(AuthContext $authContext, string $clientIp, string $userAgent): void
    {
        $userId = (int) $authContext->userId();
        $tokenHash = $authContext->tokenHash();

        if ($tokenHash !== null) {
            $this->resolveSessionStore()->revokeSingleToken($tokenHash, $userId);
            $this->resolveSseNotifier()->revokeTokenSessions([$tokenHash], 'logout');
        }

        $row = UserTable::find($userId, [UserTable::ID, UserTable::USERNAME]);
        $username = is_array($row) ? (string) ($row[UserTable::USERNAME] ?? '') : '';

        $this->dispatchNonBlockingEvent(new AdminLoggedOutEvent(
            $userId,
            $username,
            $clientIp,
            $userAgent,
            RequestId::current(),
            $this->nowIso8601()
        ));
    }

    /**
     * 在同一事务排他行锁内校验旧密码并以（状态 + session_version + 已核验 password_hash）条件更新密码，
     * 防止旧改密请求覆盖并发管理员密码重置结果，提交后同步全量吊销全部在线会话。
     */
    public function changePassword(
        AuthContext $authContext,
        string $currentPassword,
        string $newPassword,
    ): void {
        $userId = (int) $authContext->userId();
        $newHash = password_hash($newPassword, PASSWORD_DEFAULT);
        $nowDb = $this->nowDateTime()->format('Y-m-d H:i:s');

        $newSessionVersion = TransactionManager::run(static function () use ($userId, $currentPassword, $newHash, $nowDb): int {
            $lockedRow = UserTable::findByIdForUpdate($userId);
            if ($lockedRow === null) {
                throw new AuthException(Translator::trans('auth.account_not_found', [], 'system'));
            }

            if ((int) ($lockedRow[UserTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
                throw new AuthException(Translator::trans('auth.account_disabled', [], 'system'));
            }

            $storedHash = (string) ($lockedRow[UserTable::PASSWORD_HASH] ?? '');
            if ($storedHash === '' || !password_verify($currentPassword, $storedHash)) {
                $message = Translator::trans('auth.current_password_incorrect', [], 'system');

                throw new ValidationException($message, [
                    'current_password' => [$message],
                ]);
            }

            $expectedVersion = (int) ($lockedRow[UserTable::SESSION_VERSION] ?? 1);
            $affected = UserTable::updatePasswordIfMatched(
                $userId,
                $expectedVersion,
                $storedHash,
                $newHash,
                $nowDb
            );

            if ($affected !== 1) {
                throw new AuthException(Translator::trans('auth.password_or_session_changed', [], 'system'));
            }

            return $expectedVersion + 1;
        });

        // 数据库事务已提交，响应前同步清理 Redis 会话与权限缓存；若存储故障则直接抛 HTTP 503
        $revokedHashes = $this->resolveSessionStore()->revokeAllForUser($userId);
        $this->resolveSseNotifier()->revokeUserSessions(
            $userId,
            'password_changed',
            $newSessionVersion,
            $revokedHashes,
            false
        );
    }

    /**
     * 统一组装 login.data.user 与 /api/v1/auth/me 的返回结构。
     *
     * @param array{
     *     id: int,
     *     username: string,
     *     nickname: string,
     *     email: string|null,
     *     phone: string|null,
     *     dept_id: int|null,
     *     status: int,
     *     is_super_admin: bool,
     *     remark: string,
     *     last_login_at: string|null,
     *     last_login_ip: string|null,
     *     created_at: string|null,
     *     updated_at: string|null
     * } $normalizedRow
     * @param list<string> $permissions
     * @param list<array<string, mixed>> $menus
     * @param NormalizedDataScope|null $dataScope
     * @return AuthUserPayload
     */
    public static function buildAuthUserPayload(
        array $normalizedRow,
        array $permissions,
        ?string $deptName = null,
        array $menus = [],
        ?array $dataScope = null,
    ): array {
        $resolvedScope = $dataScope ?? RbacResolver::normalizeDataScope([], $normalizedRow['is_super_admin']);

        return [
            'id' => $normalizedRow['id'],
            'username' => $normalizedRow['username'],
            'nickname' => $normalizedRow['nickname'],
            'email' => $normalizedRow['email'],
            'phone' => $normalizedRow['phone'],
            'dept_id' => $normalizedRow['dept_id'],
            'dept_name' => $deptName,
            'status' => $normalizedRow['status'],
            'is_super_admin' => $normalizedRow['is_super_admin'],
            'permissions' => array_values(array_unique($permissions)),
            'data_scope' => $resolvedScope,
            'menus' => $menus,
            'last_login_at' => $normalizedRow['last_login_at'],
        ];
    }

    /**
     * 结合归属部门名称、真实数据范围与裁剪排序后的多级导航菜单树生成完整认证用户载荷。
     *
     * @param array{
     *     id: int,
     *     username: string,
     *     nickname: string,
     *     email: string|null,
     *     phone: string|null,
     *     dept_id: int|null,
     *     status: int,
     *     is_super_admin: bool,
     *     remark: string,
     *     last_login_at: string|null,
     *     last_login_ip: string|null,
     *     created_at: string|null,
     *     updated_at: string|null
     * } $normalizedRow
     * @return AuthUserPayload
     */
    private function assembleAuthUserPayload(array $normalizedRow, AuthContext $authContext): array
    {
        $deptName = null;
        if ($normalizedRow['dept_id'] !== null) {
            $deptNames = DeptTable::findNamesByIds([$normalizedRow['dept_id']]);
            $deptName = $deptNames[$normalizedRow['dept_id']] ?? null;
        }

        $menus = $this->resolveMenuService()->buildNavigationTree($authContext);
        $dataScope = RbacResolver::normalizeDataScope($authContext->dataScope(), $normalizedRow['is_super_admin']);

        return self::buildAuthUserPayload(
            $normalizedRow,
            $authContext->permissions(),
            $deptName,
            $menus,
            $dataScope
        );
    }

    private function resolveMenuService(): MenuService
    {
        if ($this->menuService !== null) {
            return $this->menuService;
        }

        $resolved = Container::get(MenuService::class);

        return $resolved instanceof MenuService ? $resolved : new MenuService();
    }

    private function resolveRbacResolver(): RbacResolver
    {
        if ($this->rbacResolver !== null) {
            return $this->rbacResolver;
        }

        $resolved = Container::get(RbacResolver::class);

        return $resolved instanceof RbacResolver ? $resolved : new RbacResolver();
    }

    private function resolveAuthoritativeSessionVersion(AuthContext $authContext): int
    {
        $userId = (int) $authContext->userId();
        $expectedVersion = null;
        if ($authContext->tokenHash() !== null) {
            $token = $this->resolveSessionStore()->getTokenPayload($authContext->tokenHash());
            if ($token === null || $token['user_id'] !== $userId) {
                throw new AuthException(Translator::trans('auth.invalid_or_expired_token', [], 'system'));
            }
            $expectedVersion = $token['session_version'];
        }

        $row = UserTable::findForAuthContext($userId);
        if ($row === null) {
            throw new AuthException(Translator::trans('auth.account_not_found', [], 'system'));
        }
        if ((int) ($row[UserTable::STATUS] ?? 0) !== UserStatus::ENABLED->value) {
            throw new AuthException(Translator::trans('auth.account_disabled', [], 'system'));
        }

        $activeVersion = (int) ($row[UserTable::SESSION_VERSION] ?? 1);
        if ($expectedVersion !== null && $activeVersion !== $expectedVersion) {
            throw new AuthException(Translator::trans('auth.session_revoked', [], 'system'));
        }

        return $activeVersion;
    }

    private function isAuthoritativeVersionUnchanged(int $userId, int $expectedVersion): bool
    {
        $row = UserTable::findForAuthContext($userId);

        return $row !== null
            && (int) ($row[UserTable::STATUS] ?? 0) === UserStatus::ENABLED->value
            && (int) ($row[UserTable::SESSION_VERSION] ?? 0) === $expectedVersion;
    }

    /**
     * 派发旁路观测事件并隔离任意监听器异常，防止审计监听器故障改写 200/401/429 认证响应。
     */
    private function dispatchNonBlockingEvent(object $event): void
    {
        try {
            $this->resolveEventBus()->dispatch($event);
        } catch (Throwable $e) {
            try {
                if (Config::get('log.default') !== null) {
                    Log::error('Non-blocking auth event listener failed.', [
                        'event' => $event::class,
                        'request_id' => RequestId::current(),
                        'exception_class' => $e::class,
                        'message' => $e->getMessage(),
                    ]);
                }
            } catch (Throwable) {
                // 严禁日志失败影响认证响应
            }
        }
    }

    private function resolveSessionStore(): RedisSessionStore
    {
        if ($this->sessionStore !== null) {
            return $this->sessionStore;
        }

        $resolved = Container::get(RedisSessionStore::class);
        if ($resolved instanceof RedisSessionStore) {
            return $resolved;
        }

        return new RedisSessionStore();
    }

    private function resolveRateLimiter(): LoginRateLimiter
    {
        if ($this->rateLimiter !== null) {
            return $this->rateLimiter;
        }

        $resolved = Container::get(LoginRateLimiter::class);
        if ($resolved instanceof LoginRateLimiter) {
            return $resolved;
        }

        return new LoginRateLimiter();
    }

    private function resolveEventBus(): EventBus
    {
        return $this->eventBus ?? EventBus::instance();
    }

    private function resolveSseNotifier(): SseNotifier
    {
        if ($this->sseNotifier !== null) {
            return $this->sseNotifier;
        }

        $resolved = Container::get(SseNotifier::class);

        return $resolved instanceof SseNotifier ? $resolved : new SseNotifier();
    }

    private function nowDateTime(): DateTimeImmutable
    {
        return new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE));
    }

    private function nowIso8601(): string
    {
        return $this->nowDateTime()->format(DateTimeImmutable::ATOM);
    }
}
