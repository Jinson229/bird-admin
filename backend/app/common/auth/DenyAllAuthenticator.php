<?php

declare(strict_types=1);

namespace app\common\auth;

use app\common\exception\AuthException;
use app\common\i18n\Translator;
use Webman\Http\Request;

/**
 * 默认拒绝认证器占位实现（Deny-by-default），在接入真实认证模块前拦截全部受保护请求。
 */
final class DenyAllAuthenticator implements AuthenticatorInterface
{
    public function authenticate(Request $request): AuthContext
    {
        throw new AuthException(Translator::trans('auth.authentication_required'));
    }
}
