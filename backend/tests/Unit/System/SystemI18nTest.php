<?php

declare(strict_types=1);

use app\common\auth\AuthContext;
use app\common\database\BaseTable;
use app\common\event\EventBus;
use app\common\exception\AuthException;
use app\common\exception\ForbiddenException;
use app\common\exception\ValidationException;
use app\common\i18n\RequestLocale;
use app\common\i18n\Translator;
use app\common\module\ModuleRegistry;
use app\common\sse\SseNotifier;
use app\common\sse\SsePendingNotificationStore;
use app\module\system\enum\MenuType;
use app\module\system\service\AuthService;
use app\module\system\service\LoginRateLimiter;
use app\module\system\service\MenuService;
use app\module\system\service\RedisSessionStore;
use app\module\system\service\RoleService;
use app\module\system\validator\ChangePasswordValidator;
use app\module\system\validator\LoginValidator;
use app\module\system\validator\UserValidator;
use Tests\Support\InMemoryRedisConnection;
use Tests\Support\InMemoryUserConnection;
use Webman\Context;

beforeEach(function (): void {
    Context::destroy();
    $registry = ModuleRegistry::instance();
    if (!$registry->isBooted()) {
        $registry->loadFromDirectory(dirname(__DIR__, 3) . '/app/module');
    }
    Translator::registerFromRegistry($registry);
});

afterEach(function (): void {
    Context::destroy();
});

test('system validators return localized 422 messages and field names in zh_CN and en', function (): void {
    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    try {
        LoginValidator::validateInput(['username' => '   ', 'password' => 'secret']);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->errors()['username'][0] ?? '')->toContain('用户名');
    }

    RequestLocale::bind(RequestLocale::LOCALE_EN);
    try {
        LoginValidator::validateInput(['username' => '   ', 'password' => 'secret']);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->errors()['username'][0] ?? '')->toBe('The username field is required.');
    }

    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    try {
        ChangePasswordValidator::validateInput([
            'current_password' => 'Password123',
            'new_password' => 'Password123',
            'new_password_confirmation' => 'Password123',
        ]);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->getMessage())->toBe('新密码不能与当前密码相同。');
    }

    RequestLocale::bind(RequestLocale::LOCALE_EN);
    try {
        ChangePasswordValidator::validateInput([
            'current_password' => 'Password123',
            'new_password' => 'Password123',
            'new_password_confirmation' => 'Password123',
        ]);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->getMessage())->toBe('The new password must be different from the current password.');
    }

    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    try {
        UserValidator::validateCreate(['username' => 'admin', 'password' => '12345678', 'nickname' => 'Admin', 'email' => '']);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->errors()['email'][0] ?? '')->toContain('邮箱')->toContain('null');
    }

    RequestLocale::bind(RequestLocale::LOCALE_EN);
    try {
        UserValidator::validateCreate(['username' => 'admin', 'password' => '12345678', 'nickname' => 'Admin', 'email' => '']);
        expect()->fail('Expected ValidationException');
    } catch (ValidationException $e) {
        expect($e->errors()['email'][0] ?? '')->toContain('email')->toContain('null');
    }
});

test('AuthService returns bilingual auth errors and queues bilingual SSE login welcome notifications', function (): void {
    $db = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $db);
    $db->seedUser([
        'id' => 1,
        'username' => 'admin',
        'password_hash' => password_hash('Secret123!', PASSWORD_DEFAULT),
        'nickname' => 'Alice',
        'status' => 1,
        'is_super_admin' => 1,
        'session_version' => 1,
    ]);

    $redis = new InMemoryRedisConnection(1700000000);
    $store = new RedisSessionStore($redis, 86400, 43200, 900, static fn(): int => $redis->now);
    $limiter = new LoginRateLimiter($redis);
    /** @var array<string, string> $pendingKv */
    $pendingKv = [];
    $pendingStore = new SsePendingNotificationStore(
        static function (string $key, string $payload, int $ttl) use (&$pendingKv): void {
            $pendingKv[$key] = $payload;
        },
        static function (string $key) use (&$pendingKv): ?string {
            if (!isset($pendingKv[$key])) {
                return null;
            }
            $value = $pendingKv[$key];
            unset($pendingKv[$key]);

            return $value;
        },
        'test-sse-channel'
    );
    $sseNotifier = new SseNotifier(static function (): void {}, 'test-sse-channel', null, $pendingStore);
    $authService = new AuthService($store, $limiter, new EventBus(), null, null, $sseNotifier);

    // Invalid credentials in Chinese
    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    expect(static fn() => $authService->login('admin', 'wrong-pass', '127.0.0.1', 'UA'))
        ->toThrow(AuthException::class, '用户名或密码错误');

    // Invalid credentials in English
    RequestLocale::bind(RequestLocale::LOCALE_EN);
    expect(static fn() => $authService->login('admin', 'wrong-pass', '127.0.0.1', 'UA'))
        ->toThrow(AuthException::class, 'Invalid username or password');

    // Successful login in Chinese -> Chinese SSE welcome notification
    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    $zhLogin = $authService->login('admin', 'Secret123!', '127.0.0.1', 'UA');
    $zhTokenHash = hash('sha256', $zhLogin['access_token']);
    $zhPending = $pendingStore->consumeForToken($zhTokenHash);
    expect($zhPending)->toHaveCount(1)
        ->and($zhPending[0]['title'])->toBe('登录成功')
        ->and($zhPending[0]['content'])->toBe('欢迎回来，Alice')
        ->and($zhPending[0]['category'])->toBe('登录提醒');

    // Successful login in English -> English SSE welcome notification
    RequestLocale::bind(RequestLocale::LOCALE_EN);
    $enLogin = $authService->login('admin', 'Secret123!', '127.0.0.1', 'UA');
    $enTokenHash = hash('sha256', $enLogin['access_token']);
    $enPending = $pendingStore->consumeForToken($enTokenHash);
    expect($enPending)->toHaveCount(1)
        ->and($enPending[0]['title'])->toBe('Login Successful')
        ->and($enPending[0]['content'])->toBe('Welcome back, Alice')
        ->and($enPending[0]['category'])->toBe('Sign-in Notice');
});

test('MenuService and RoleService::listGrantOptions implement A1 menu localization, is_custom_title, display_title, and independent grant permissions', function (): void {
    $db = new InMemoryUserConnection();
    Context::set(BaseTable::CONNECTION_OVERRIDE_PREFIX . 'mysql', $db);

    $sysDirId = $db->seedMenu([
        'parent_id' => null,
        'code' => 'system',
        'type' => MenuType::DIRECTORY->value,
        'title' => '系统管理',
        'icon' => 'Settings',
        'route_path' => null,
        'permission_code' => null,
        'sort' => 10,
        'visible' => 1,
        'status' => 1,
    ]);
    $usersMenuId = $db->seedMenu([
        'parent_id' => $sysDirId,
        'code' => 'system.users',
        'type' => MenuType::MENU->value,
        'title' => '管理员管理',
        'icon' => 'Users',
        'route_path' => '/system/users',
        'permission_code' => 'system:user:list',
        'sort' => 10,
        'visible' => 1,
        'status' => 1,
    ]);
    // 手工改名的内置菜单
    $db->seedMenu([
        'parent_id' => $sysDirId,
        'code' => 'system.roles',
        'type' => MenuType::MENU->value,
        'title' => '权限角色',
        'icon' => 'Shield',
        'route_path' => '/system/roles',
        'permission_code' => 'system:role:list',
        'sort' => 15,
        'visible' => 1,
        'status' => 1,
    ]);
    // 运维手工新增的自定义菜单
    $db->seedMenu([
        'parent_id' => $sysDirId,
        'code' => 'custom.reports',
        'type' => MenuType::MENU->value,
        'title' => '经营报表',
        'icon' => 'FileText',
        'route_path' => '/custom/reports',
        'permission_code' => 'system:role:update',
        'sort' => 30,
        'visible' => 1,
        'status' => 1,
    ]);

    $registry = new ModuleRegistry();
    $registry->loadFromDirectory(dirname(__DIR__, 3) . '/app/module');
    $menuService = new MenuService($registry);
    $superAdmin = new AuthContext(1, [], ['all' => true], true);

    // 1. 英文导航树：未改名内置菜单翻译 + is_custom_title=false；手工改名与自定义菜单保留原值 + is_custom_title=true
    RequestLocale::bind(RequestLocale::LOCALE_EN);
    $enNav = $menuService->buildNavigationTree($superAdmin);
    expect($enNav)->toHaveCount(1)
        ->and($enNav[0]['title'])->toBe('System')
        ->and($enNav[0]['is_custom_title'])->toBeFalse()
        ->and($enNav[0]['children'][0]['title'])->toBe('Administrators')
        ->and($enNav[0]['children'][0]['is_custom_title'])->toBeFalse()
        ->and($enNav[0]['children'][1]['title'])->toBe('权限角色')
        ->and($enNav[0]['children'][1]['is_custom_title'])->toBeTrue()
        ->and($enNav[0]['children'][2]['title'])->toBe('经营报表')
        ->and($enNav[0]['children'][2]['is_custom_title'])->toBeTrue();

    // 2. 菜单管理树与详情：保留原库 title，附带只读 display_title，且英文筛选能命中 display_title
    $enTree = $menuService->listTree(['title' => 'Administrators', 'status' => null, 'type' => null]);
    expect($enTree)->toHaveCount(1)
        ->and($enTree[0]['title'])->toBe('系统管理')
        ->and($enTree[0]['display_title'])->toBe('System')
        ->and($enTree[0]['children'])->toHaveCount(1)
        ->and($enTree[0]['children'][0]['title'])->toBe('管理员管理')
        ->and($enTree[0]['children'][0]['display_title'])->toBe('Administrators');

    $detail = $menuService->detail($usersMenuId);
    expect($detail['title'])->toBe('管理员管理')
        ->and($detail['display_title'])->toBe('Administrators');

    // 英文模式下提交原库 title 修改 sort，不覆写原库 title
    $updated = $menuService->update($superAdmin, $usersMenuId, [
        'parent_id' => $sysDirId,
        'type' => MenuType::MENU->value,
        'title' => $detail['title'],
        'icon' => 'Users',
        'route_path' => '/system/users',
        'permission_code' => 'system:user:list',
        'sort' => 25,
        'visible' => true,
        'status' => 1,
    ]);
    expect($updated['title'])->toBe('管理员管理')
        ->and($updated['display_title'])->toBe('Administrators')
        ->and($updated['sort'])->toBe(25);

    // 3. RoleService::listGrantOptions：不依赖 system:menu:list，仅需 role:create 或 role:update，并输出 display_title
    $roleService = new RoleService();
    $roleEditorOnly = new AuthContext(2, ['system:role:update', 'system:user:list'], ['self_only' => true], false);
    $grantOptions = $roleService->listGrantOptions($roleEditorOnly);
    expect($grantOptions)->toHaveCount(1)
        ->and($grantOptions[0]['title'])->toBe('系统管理')
        ->and($grantOptions[0]['display_title'])->toBe('System')
        ->and($grantOptions[0]['children'][0]['title'])->toBe('管理员管理')
        ->and($grantOptions[0]['children'][0]['display_title'])->toBe('Administrators')
        ->and($grantOptions[0]['children'][1]['title'])->toBe('经营报表')
        ->and($grantOptions[0]['children'][1]['display_title'])->toBe('经营报表');

    $noRoleWriteActor = new AuthContext(3, ['system:menu:list'], ['self_only' => true], false);
    expect(static fn() => $roleService->listGrantOptions($noRoleWriteActor))
        ->toThrow(ForbiddenException::class, 'Role create or update permission required');

    RequestLocale::bind(RequestLocale::LOCALE_ZH_CN);
    expect(static fn() => $roleService->listGrantOptions($noRoleWriteActor))
        ->toThrow(ForbiddenException::class, '需要角色新建或编辑权限');
});
