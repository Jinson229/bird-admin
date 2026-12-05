<?php

declare(strict_types=1);

namespace app\module\system\command;

use app\common\database\TransactionManager;
use app\common\exception\ServiceUnavailableException;
use app\common\http\JsonSerializer;
use app\module\system\enum\UserStatus;
use app\module\system\service\RedisSessionStore;
use app\module\system\table\UserTable;
use DateTimeImmutable;
use DateTimeZone;
use Illuminate\Database\QueryException;
use RuntimeException;
use support\Container;
use Symfony\Component\Console\Attribute\AsCommand;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Helper\QuestionHelper;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;
use Symfony\Component\Console\Question\Question;

/**
 * 超级管理员初始化与应急重置密码控制台命令（php webman system:init-admin）。
 * 严禁从 .env 读取默认超管密码：交互模式强制隐藏密码回显并二次确认，
 * 非交互模式支持 --password-stdin（推荐管道防泄露）或 --password，支持 --reset-password 应急重置并吊销全部在线会话。
 */
#[AsCommand(name: 'system:init-admin', description: '初始化或应急重置超级管理员账号')]
final class InitAdminCommand extends Command
{
    public const string DEFAULT_USERNAME = 'admin';

    public const string DEFAULT_NICKNAME = 'Super Admin';

    private const string USERNAME_PATTERN = '/^[a-z0-9_-]{3,64}$/';

    private const int MIN_PASSWORD_LENGTH = 8;

    private const int MAX_PASSWORD_LENGTH = 64;

    private ?RedisSessionStore $sessionStore;

    /** @var resource|null */
    private $passwordInputStream;

    /**
     * @param resource|null $passwordInputStream 仅供测试替换 --password-stdin 读取流，生产默认使用 STDIN
     */
    public function __construct(?RedisSessionStore $sessionStore = null, $passwordInputStream = null)
    {
        parent::__construct();
        $this->sessionStore = $sessionStore;
        $this->passwordInputStream = is_resource($passwordInputStream) ? $passwordInputStream : null;
    }

    protected function configure(): void
    {
        $this
            ->addOption('username', 'u', InputOption::VALUE_REQUIRED, '超级管理员登录名（3-64 位小写字母、数字、下划线或短横线，默认 admin）')
            ->addOption('nickname', null, InputOption::VALUE_REQUIRED, '显示昵称（1-64 字符，默认 Super Admin）')
            ->addOption('password-stdin', null, InputOption::VALUE_NONE, '从标准输入读取一行密码（推荐用于 CI/脚本管道，避免明文暴露在命令行参数中）')
            ->addOption('password', null, InputOption::VALUE_REQUIRED, '显式传入密码（仅限受控自动化环境，生产多用户终端建议使用交互模式或 --password-stdin）')
            ->addOption('reset-password', null, InputOption::VALUE_NONE, '显式应急重置已存在启用态超级管理员密码，并同步吊销全部在线会话');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        $resetPassword = (bool) $input->getOption('reset-password');

        try {
            $username = $this->resolveUsername($input, $output);
            $nickname = $resetPassword ? self::DEFAULT_NICKNAME : $this->resolveNickname($input, $output);
            $password = $this->resolvePassword($input, $output, $resetPassword);
        } catch (RuntimeException $e) {
            $output->writeln('<error>' . $e->getMessage() . '</error>');

            return Command::FAILURE;
        }

        if ($resetPassword) {
            return $this->executeResetPassword($username, $password, $output);
        }

        return $this->executeCreateOrSkip($username, $password, $nickname, $output);
    }

    private function executeCreateOrSkip(
        string $username,
        string $password,
        string $nickname,
        OutputInterface $output,
    ): int {
        $nowDb = $this->nowDbString();
        $passwordHash = password_hash($password, PASSWORD_DEFAULT);

        try {
            $outcome = TransactionManager::run(static function () use ($username, $passwordHash, $nickname, $nowDb): array {
                $existing = UserTable::findByUsernameForAuth($username);
                if ($existing !== null) {
                    $isSuperAdmin = (int) ($existing[UserTable::IS_SUPER_ADMIN] ?? 0) === 1;
                    $isEnabled = (int) ($existing[UserTable::STATUS] ?? 0) === UserStatus::ENABLED->value;

                    if ($isSuperAdmin && $isEnabled) {
                        return ['status' => 'skipped', 'id' => (int) $existing[UserTable::ID]];
                    }

                    return [
                        'status' => 'conflict',
                        'message' => sprintf(
                            'Refusing to initialize super admin "%s": existing account is not an enabled super admin (is_super_admin=%d, status=%d).',
                            $username,
                            (int) ($existing[UserTable::IS_SUPER_ADMIN] ?? 0),
                            (int) ($existing[UserTable::STATUS] ?? 0)
                        ),
                    ];
                }

                $newId = UserTable::insertSuperAdmin($username, $passwordHash, $nickname, $nowDb);

                return ['status' => 'created', 'id' => $newId];
            });
        } catch (QueryException $e) {
            $sqlState = (string) ($e->errorInfo[0] ?? '');
            $driverCode = (int) ($e->errorInfo[1] ?? 0);
            if ($sqlState === '23000' && $driverCode === 1062) {
                $output->writeln(sprintf('<error>Super admin "%s" was created concurrently; re-run to verify state.</error>', $username));

                return Command::FAILURE;
            }

            throw $e;
        }

        if ($outcome['status'] === 'conflict') {
            $output->writeln('<error>' . (string) $outcome['message'] . '</error>');

            return Command::FAILURE;
        }

        if ($outcome['status'] === 'skipped') {
            $output->writeln(sprintf('<comment>Enabled super admin "%s" (id=%d) already exists; skipped without modification.</comment>', $username, (int) $outcome['id']));

            return Command::SUCCESS;
        }

        $output->writeln(sprintf('<info>Super admin "%s" (id=%d) initialized successfully.</info>', $username, (int) $outcome['id']));

        return Command::SUCCESS;
    }

    private function executeResetPassword(
        string $username,
        string $password,
        OutputInterface $output,
    ): int {
        $nowDb = $this->nowDbString();
        $passwordHash = password_hash($password, PASSWORD_DEFAULT);

        $result = TransactionManager::run(static function () use ($username, $passwordHash, $nowDb): array {
            $existing = UserTable::findByUsernameForAuth($username);
            if ($existing === null) {
                return [
                    'ok' => false,
                    'message' => sprintf('Cannot reset password: super admin "%s" does not exist.', $username),
                ];
            }

            $userId = (int) $existing[UserTable::ID];
            // 事务内排他行锁复核启用态与超管身份，避免与并发禁用/删除交错
            $locked = UserTable::findByIdForUpdate($userId);
            if (
                $locked === null
                || (int) ($locked[UserTable::IS_SUPER_ADMIN] ?? 0) !== 1
                || (int) ($locked[UserTable::STATUS] ?? 0) !== UserStatus::ENABLED->value
            ) {
                return [
                    'ok' => false,
                    'message' => sprintf('Cannot reset password: account "%s" is not an enabled super admin.', $username),
                ];
            }

            UserTable::incrementSessionVersion($userId, $nowDb, [
                UserTable::PASSWORD_HASH => $passwordHash,
            ]);

            return ['ok' => true, 'id' => $userId];
        });

        if (!$result['ok']) {
            $output->writeln('<error>' . (string) $result['message'] . '</error>');

            return Command::FAILURE;
        }

        $userId = (int) $result['id'];

        try {
            $this->resolveSessionStore()->revokeAllForUser($userId);
        } catch (ServiceUnavailableException $e) {
            $output->writeln(sprintf(
                '<error>Password and session_version updated for super admin "%s" (id=%d), so old tokens are rejected by DB check, but Redis session cleanup failed: %s</error>',
                $username,
                $userId,
                $e->getMessage()
            ));

            return Command::FAILURE;
        }

        $output->writeln(sprintf('<info>Super admin "%s" (id=%d) password reset and active sessions revoked.</info>', $username, $userId));

        return Command::SUCCESS;
    }

    private function resolveUsername(InputInterface $input, OutputInterface $output): string
    {
        $rawOption = $input->getOption('username');
        $raw = is_string($rawOption) ? $rawOption : null;

        if ($raw === null && $input->isInteractive()) {
            $helper = $this->questionHelper();
            $question = new Question(sprintf('超级管理员用户名 [%s]: ', self::DEFAULT_USERNAME), self::DEFAULT_USERNAME);
            $answer = $helper->ask($input, $output, $question);
            $raw = is_string($answer) ? $answer : self::DEFAULT_USERNAME;
        }

        $normalized = strtolower(trim($raw ?? self::DEFAULT_USERNAME));
        if ($normalized === '' || preg_match(self::USERNAME_PATTERN, $normalized) !== 1) {
            throw new RuntimeException('Username must be 3-64 characters matching [a-z0-9_-].');
        }

        return $normalized;
    }

    private function resolveNickname(InputInterface $input, OutputInterface $output): string
    {
        $rawOption = $input->getOption('nickname');
        $raw = is_string($rawOption) ? $rawOption : null;

        if ($raw === null && $input->isInteractive()) {
            $helper = $this->questionHelper();
            $question = new Question(sprintf('显示昵称 [%s]: ', self::DEFAULT_NICKNAME), self::DEFAULT_NICKNAME);
            $answer = $helper->ask($input, $output, $question);
            $raw = is_string($answer) ? $answer : self::DEFAULT_NICKNAME;
        }

        $trimmed = trim($raw ?? self::DEFAULT_NICKNAME);
        if ($trimmed === '' || mb_strlen($trimmed) > 64) {
            throw new RuntimeException('Nickname must be between 1 and 64 characters.');
        }

        return $trimmed;
    }

    private function resolvePassword(InputInterface $input, OutputInterface $output, bool $resetPassword): string
    {
        $useStdin = (bool) $input->getOption('password-stdin');
        $rawOption = $input->getOption('password');
        $hasOptionPassword = is_string($rawOption);

        if ($useStdin && $hasOptionPassword) {
            throw new RuntimeException('Cannot use both --password and --password-stdin simultaneously.');
        }

        if ($useStdin) {
            $password = $this->readPasswordFromStream();
            $this->assertValidPassword($password);

            return $password;
        }

        if ($hasOptionPassword) {
            $this->assertValidPassword($rawOption);

            return $rawOption;
        }

        if (!$input->isInteractive()) {
            throw new RuntimeException('Password is required in non-interactive mode (provide --password-stdin or --password).');
        }

        $helper = $this->questionHelper();
        $prompt = $resetPassword ? '请输入新超级管理员密码（至少 8 位，不回显）: ' : '请输入超级管理员密码（至少 8 位，不回显）: ';
        $passwordQuestion = new Question($prompt);
        $passwordQuestion->setHidden(true);
        $passwordQuestion->setHiddenFallback(false);
        $first = $helper->ask($input, $output, $passwordQuestion);
        $password = is_string($first) ? $first : '';
        $this->assertValidPassword($password);

        $confirmQuestion = new Question('请再次确认密码（不回显）: ');
        $confirmQuestion->setHidden(true);
        $confirmQuestion->setHiddenFallback(false);
        $second = $helper->ask($input, $output, $confirmQuestion);
        $confirmation = is_string($second) ? $second : '';

        if ($password !== $confirmation) {
            throw new RuntimeException('Password confirmation does not match.');
        }

        return $password;
    }

    private function readPasswordFromStream(): string
    {
        $stream = $this->passwordInputStream ?? STDIN;
        $line = fgets($stream);
        if ($line === false) {
            return '';
        }

        return rtrim($line, "\r\n");
    }

    private function assertValidPassword(string $password): void
    {
        $length = strlen($password);
        if ($length < self::MIN_PASSWORD_LENGTH || $length > self::MAX_PASSWORD_LENGTH) {
            throw new RuntimeException(sprintf(
                'Password must be between %d and %d characters.',
                self::MIN_PASSWORD_LENGTH,
                self::MAX_PASSWORD_LENGTH
            ));
        }
    }

    private function questionHelper(): QuestionHelper
    {
        $helperSet = $this->getHelperSet();
        if ($helperSet !== null && $helperSet->has('question')) {
            $helper = $helperSet->get('question');
            if ($helper instanceof QuestionHelper) {
                return $helper;
            }
        }

        return new QuestionHelper();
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

    private function nowDbString(): string
    {
        return (new DateTimeImmutable('now', new DateTimeZone(JsonSerializer::DEFAULT_TIMEZONE)))
            ->format('Y-m-d H:i:s');
    }
}
