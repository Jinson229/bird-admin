# Spec Delta

## ADDED Requirements

### Requirement: 真实 Redis 集成测试与隔离键空间 CI 门禁
后端集成验收与 CI 流水线 MUST 在执行后端门禁时提供真实 Redis 服务容器（与真实 MySQL 并行就绪），使用独立测试数据库与带随机/专属前缀的隔离测试键空间运行会话续期、全量吊销、原子限流与双连接数据库并发集成测试，并在测试结束后精准清理测试前缀键。

#### Scenario: CI 后端门禁连接真实 MySQL 与 Redis 完成集成验证
- **WHEN** CI 触发 `backend-gates` 运行 `composer test:integration`
- **THEN** 流水线启动健康检查就绪的 MySQL 8 与 Redis 7 服务容器，验证真实 Redis 下的令牌续期、索引维护与清理、独立锁限流、存储故障与恢复以及真实双 MySQL 连接并发护栏，全部通过后才允许 `ci-gate` 通过

#### Scenario: 集成测试使用隔离键空间且不污染其他 Redis 数据库
- **WHEN** 本地或 CI 环境在非空 Redis 实例上执行 `composer test:integration`
- **THEN** 测试仅读写独立 `TEST_REDIS_DATABASE` 与专属测试键前缀，结束后仅清理该测试前缀下的键，不执行全局清空命令
