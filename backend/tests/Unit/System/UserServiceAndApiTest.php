<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\exception\ConflictException;
use app\common\exception\ForbiddenException;
use app\common\exception\NotFoundException;
use app\common\exception\ServiceUnavailableException;
use app\module\system\api\UserApi;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\UserService;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

beforeEach(function (): void {
    Context::destroy();
});

afterEach(function (): void {
    Context::destroy();
});

test('UserService enforces self protection (409), last enabled super admin lock (409), non-super-admin guard (403), and 503 on Redis revocation failure', function (): void {
    $conn = new InMemoryUserConnection();
    $superId = $conn->seedUser([
        'username' => 'root',
        'password_hash' => password_hash('RootPass123', PASSWORD_DEFAULT),
        'nickname' => 'Root',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);
    $normalId = $conn->seedUser([
        'username' => 'operator',
        'password_hash' => password_hash('OperPass123', PASSWORD_DEFAULT),
        'nickname' => 'Operator',
        'status' => 1,
        'is_super_admin' => 0,
        'session_version' => 1,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $service = new UserService($store);

    $superActor = new AuthContext($superId, [], ['all' => true], true);
    $normalActor = new AuthContext($normalId, [
        'system:user:list',
        'system:user:view',
        'system:user:create',
        'system:user:update',
        'system:user:reset-password',
        'system:user:kick',
        'system:user:delete',
    ], [], false);

    // 1. 禁止禁用或删除自身 -> 唯一状态码 HTTP 409
    expect(static fn() => $service->update($superActor, $superId, [
        'nickname' => 'Root',
        'status' => 0,
        'has_email' => false,
        'email' => null,
        'has_phone' => false,
        'phone' => null,
        'has_remark' => false,
        'remark' => '',
    ]))->toThrow(ConflictException::class);

    expect(static fn() => $service->delete($superActor, $superId))
        ->toThrow(ConflictException::class);

    // 2. 非超管不可编辑、重置密码、强制下线、删除超管 -> HTTP 403
    expect(static fn() => $service->update($normalActor, $superId, [
        'nickname' => 'Hacked',
        'status' => 1,
        'has_email' => false,
        'email' => null,
        'has_phone' => false,
        'phone' => null,
        'has_remark' => false,
        'remark' => '',
    ]))->toThrow(ForbiddenException::class);

    expect(static fn() => $service->resetPassword($normalActor, $superId, 'NewSuperPass123'))
        ->toThrow(ForbiddenException::class);
    expect(static fn() => $service->kick($normalActor, $superId))
        ->toThrow(ForbiddenException::class);
    expect(static fn() => $service->delete($normalActor, $superId))
        ->toThrow(ForbiddenException::class);

    // 3. 仅有最后一名启用超管时，即使另一超管身份也不得禁用或删除该最后超管 -> HTTP 409
    $ghostSuperActor = new AuthContext(999, [], ['all' => true], true);
    expect(static fn() => $service->update($ghostSuperActor, $superId, [
        'nickname' => 'Root',
        'status' => 0,
        'has_email' => false,
        'email' => null,
        'has_phone' => false,
        'phone' => null,
        'has_remark' => false,
        'remark' => '',
    ]))->toThrow(ConflictException::class);
    expect(static fn() => $service->delete($ghostSuperActor, $superId))
        ->toThrow(ConflictException::class);

    // 4. 重复用户名返回 HTTP 409；不存在目标返回 HTTP 404
    expect(static fn() => $service->create([
        'username' => 'operator',
        'password' => 'ValidPass123',
        'nickname' => 'Dup',
        'email' => null,
        'phone' => null,
        'remark' => '',
        'status' => 1,
    ]))->toThrow(ConflictException::class);
    expect(static fn() => $service->detail(99999))->toThrow(NotFoundException::class);

    // 5. 强制下线遇到 Redis 故障必须抛 HTTP 503，但数据库 session_version 已持久化递增
    $issued = $store->issueToken($normalId, 1, '127.0.0.1', 'UA');
    $redis->failAll = true;
    expect(static fn() => $service->kick($superActor, $normalId))
        ->toThrow(ServiceUnavailableException::class);
    expect($conn->rows[$normalId]['session_version'])->toBe(2);

    // Redis 恢复后重试幂等 kick 彻底清空旧令牌
    $redis->failAll = false;
    $service->kick($superActor, $normalId);
    expect($store->getTokenPayload($issued['token_hash']))->toBeNull()
        ->and($conn->rows[$normalId]['session_version'])->toBe(3);
});

test('UserApi::findByIds batches unique IDs in a single query, short-circuits empty input, and strips sensitive fields', function (): void {
    $conn = new InMemoryUserConnection();
    $id1 = $conn->seedUser([
        'username' => 'alice',
        'password_hash' => 'secret-1',
        'nickname' => 'Alice',
        'status' => 1,
        'dept_id' => 10,
    ]);
    $id2 = $conn->seedUser([
        'username' => 'bob',
        'password_hash' => 'secret-2',
        'nickname' => 'Bob',
        'status' => 0,
        'dept_id' => null,
    ]);
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $conn);

    // 空输入短路不发起数据库查询
    expect(UserApi::findByIds([]))->toBe([])
        ->and($conn->executedSql)->toBe([]);

    // 重复 ID 与不存在 ID 合并为单次 WHERE IN 查询
    $result = UserApi::findByIds([$id1, $id2, $id1, 99999]);
    expect($conn->executedSql)->toHaveCount(1)
        ->and(array_keys($result))->toBe([$id1, $id2])
        ->and($result[$id1])->toBe([
            'id' => $id1,
            'username' => 'alice',
            'nickname' => 'Alice',
            'status' => 1,
            'dept_id' => 10,
        ])
        ->and($result[$id2]['dept_id'])->toBeNull()
        ->and(array_key_exists('password_hash', $result[$id1]))->toBeFalse();
});
