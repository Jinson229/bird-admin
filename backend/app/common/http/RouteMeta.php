<?php

declare(strict_types=1);

namespace app\common\http;

use support\Container;
use Webman\Http\Request;
use Webman\Route\Route;

final class RouteMeta
{
    /** @var array<string, array{public: bool, auth_only: bool, permission: ?string}> */
    private array $routes = [];

    public static function instance(): self
    {
        $resolved = Container::get(self::class);
        if ($resolved instanceof self) {
            return $resolved;
        }

        return new self();
    }

    public function markPublic(Route $route): Route
    {
        $key = self::routeKey($route);
        $existing = $this->routes[$key] ?? ['public' => false, 'auth_only' => false, 'permission' => null];
        $this->routes[$key] = [
            'public' => true,
            'auth_only' => $existing['auth_only'],
            'permission' => $existing['permission'],
        ];

        return $route;
    }

    public function allowAuthenticatedOnly(Route $route): Route
    {
        $key = self::routeKey($route);
        $existing = $this->routes[$key] ?? ['public' => false, 'auth_only' => false, 'permission' => null];
        $this->routes[$key] = [
            'public' => $existing['public'],
            'auth_only' => true,
            'permission' => $existing['permission'],
        ];

        return $route;
    }

    public function requirePermission(Route $route, string $permission): Route
    {
        $key = self::routeKey($route);
        $existing = $this->routes[$key] ?? ['public' => false, 'auth_only' => false, 'permission' => null];
        $this->routes[$key] = [
            'public' => $existing['public'],
            'auth_only' => false,
            'permission' => $permission,
        ];

        return $route;
    }

    public function isPublic(?Route $route): bool
    {
        if ($route === null) {
            return false;
        }

        return $this->get($route)['public'];
    }

    public function isAuthenticatedOnly(?Route $route): bool
    {
        if ($route === null) {
            return false;
        }

        return $this->get($route)['auth_only'];
    }

    public function isPublicRequest(Request $request): bool
    {
        if ($request->route !== null) {
            return $this->isPublic($request->route);
        }

        // Unmatched requests dispatched to Route::fallback have no route/controller/action
        return $request->controller === '' && $request->action === '';
    }

    public function permission(?Route $route): ?string
    {
        if ($route === null) {
            return null;
        }

        return $this->get($route)['permission'];
    }

    public function clear(): void
    {
        $this->routes = [];
    }

    /**
     * @return array{public: bool, auth_only: bool, permission: ?string}
     */
    private function get(Route $route): array
    {
        $key = self::routeKey($route);

        return $this->routes[$key] ?? [
            'public' => false,
            'auth_only' => false,
            'permission' => null,
        ];
    }

    private static function routeKey(Route $route): string
    {
        $methods = [];
        foreach ($route->getMethods() as $method) {
            $methods[] = strtoupper((string) $method);
        }
        sort($methods);

        $path = '/' . trim($route->getPath(), '/');
        if ($methods === [] && $path === '/') {
            return 'FALLBACK';
        }

        return implode('|', $methods) . ' ' . $path;
    }
}
