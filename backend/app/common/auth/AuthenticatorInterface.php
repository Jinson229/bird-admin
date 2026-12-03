<?php

declare(strict_types=1);

namespace app\common\auth;

use Webman\Http\Request;

interface AuthenticatorInterface
{
    public function authenticate(Request $request): AuthContext;
}
