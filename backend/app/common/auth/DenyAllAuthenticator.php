<?php

declare(strict_types=1);

namespace app\common\auth;

use app\common\exception\AuthException;
use Webman\Http\Request;

final class DenyAllAuthenticator implements AuthenticatorInterface
{
    public function authenticate(Request $request): AuthContext
    {
        throw new AuthException('Authentication required');
    }
}
