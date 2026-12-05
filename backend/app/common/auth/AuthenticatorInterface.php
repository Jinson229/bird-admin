<?php

declare(strict_types=1);

namespace app\common\auth;

use Webman\Http\Request;

/**
 * 请求认证器契约，由具体认证模块实现并通过 config/dependence.php 注入。
 */
interface AuthenticatorInterface
{
    /**
     * 校验请求凭证并返回绑定到当前请求的认证上下文；失败时抛出 AuthException。
     */
    public function authenticate(Request $request): AuthContext;
}
