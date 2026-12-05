# backend/data-access Specification

## Purpose

定义后端无 ORM 数据访问基座、不可绕过的可写与排序白名单防线、强制分页与全边界 422 校验、列表稳定排序、独立参数校验适配、数据库迁移基座以及真实 MySQL 隔离验证的外部行为契约，兼顾 Workerman 常驻内存性能与数据安全。

## Requirements

### Requirement: 静态无状态薄表查询与隔离
数据访问基座 MUST 以静态无状态薄表类封装底层 Query Builder，每次发起只读查询 MUST 创建全新的查询构建器实例并返回纯关联数组结果，不引入 ORM 模型实例化，且不在类属性中保存任何请求态查询条件。

#### Scenario: 连续两次查询互相隔离
- **WHEN** 在同一常驻进程内先后对同一薄表类构造两条不同筛选条件的查询
- **THEN** 两次调用获得相互独立的查询构建器实例，第一条查询的条件不会残留或污染第二条查询

#### Scenario: 显式列集合查询杜绝 SELECT 星号
- **WHEN** 通过薄表基座执行默认单条或列表查询
- **THEN** 生成的查询仅选择该表显式声明的列集合，且返回结果为纯关联数组或 `null`

### Requirement: 不可绕过的受控写入白名单与排序白名单防护
数据访问基座 MUST 要求所有数据库写入（插入、按主键更新、按条件更新、删除）经过薄表受控方法并强制执行可写字段白名单过滤，禁止业务代码直接通过原始查询构建器写入绕过白名单，且动态排序字段 MUST 受可排序白名单约束。

#### Scenario: 写入与条件更新过滤未在可写白名单中的字段
- **WHEN** 调用受控插入、主键更新或条件更新（`updateWhere`）并混入非白名单字段（如 `is_super_admin` 或伪造主键）
- **THEN** 基座仅保留可写白名单内允许的字段参与写入，未授权字段被剥离；若过滤后无可写字段或条件更新缺少条件则抛出异常

#### Scenario: 尝试通过原始查询构建器直接写入被静态分析与架构门禁拦截
- **WHEN** 业务代码直接调用 `XxxTable::query()->update(...)`、`insert(...)`、`upsert(...)` 或 `delete()` 绕过受控薄表写方法
- **THEN** 静态分析与架构测试门禁失败并定位到违规调用点

#### Scenario: 传入未在可排序白名单中的排序字段
- **WHEN** 列表查询请求指定一个不在表可排序白名单内的 `sort_by` 值（包括含 SQL 片段的恶意字符串）
- **THEN** 基座拒绝将其拼入排序子句并抛出 HTTP 422 参数校验异常

### Requirement: 强制分页契约与全边界 422 校验
所有列表分页能力 MUST 输出统一结构 `{ items, total, page, page_size }`，默认 `page = 1`、`page_size = 20`，硬上限 `100`；任何越界或非整数分页参数 MUST 在校验层与基座分页层双重拦截并返回 HTTP 422。

#### Scenario: 缺省分页参数使用默认值
- **WHEN** 列表查询未传入 `page` 与 `page_size`
- **THEN** 基座按 `page = 1` 与 `page_size = 20` 执行查询并返回标准分页结构

#### Scenario: page_size 超过硬上限 100
- **WHEN** 客户端传入 `page_size = 101`
- **THEN** 系统拒绝查询并返回 HTTP 422 参数校验错误与 `page_size` 字段错误明细

#### Scenario: page_size 小于 1 或 page 小于 1
- **WHEN** 客户端传入 `page_size = 0`、`page_size = -5` 或 `page = 0`
- **THEN** 系统拒绝查询并返回 HTTP 422 参数校验错误与对应字段错误明细

#### Scenario: 分页参数为非整数值
- **WHEN** 客户端传入 `page = "abc"`、`page_size = "10.5"` 或布尔/数组类型分页参数
- **THEN** 系统拒绝查询并返回 HTTP 422 参数校验错误

#### Scenario: 满足筛选条件的记录为空
- **WHEN** 合法分页查询匹配到 0 条记录
- **THEN** 系统返回 `{ items: [], total: 0, page: <page>, page_size: <page_size> }`

### Requirement: 列表稳定排序保证
分页列表查询 MUST 保证跨页排序稳定性：当请求按非唯一列排序或采用默认排序时，系统 MUST 自动追加表主键作为次级稳定排序键，防止相同排序值记录在翻页时漂移或重复。

#### Scenario: 按非唯一字段排序时自动追加主键次级排序
- **WHEN** 列表查询指定按 `created_at` 降序排序（且 `created_at` 不是主键）
- **THEN** 生成的排序子句以 `created_at DESC` 为主排序，并自动追加 `<primary_key> DESC` 作为次级排序

#### Scenario: 已按主键排序时不重复追加主键排序
- **WHEN** 列表查询指定直接按表主键排序
- **THEN** 生成的排序子句仅包含一次主键排序，不产生冗余排序条件

### Requirement: 独立校验器统一输出 422 字段明细
基座参数校验器 MUST 适配底层验证组件，在任意字段校验失败时抛出 HTTP 422 校验异常并完整保留按字段分组的错误明细，而非退化为 HTTP 400 单条错误消息。

#### Scenario: 多字段校验失败返回完整字段明细
- **WHEN** 请求体同时存在多个不合法字段
- **THEN** 校验器抛出 HTTP 422 校验异常，且 `errors` 对象包含全部失败字段及其错误消息数组

### Requirement: 数据库迁移配置与真实 MySQL 隔离验证
项目 MUST 提供基于环境变量驱动的数据库迁移配置（兼容 `APP_ENV=local` 自动映射至开发迁移环境）与隔离测试表验证能力，于真实 MySQL 环境中验证迁移、回滚、分页计数、关联数组返回、事件异常回滚、嵌套事务局部回滚与提交后回调行为。

#### Scenario: 迁移配置从环境变量读取连接信息
- **WHEN** 执行迁移配置加载并设置数据库连接环境变量
- **THEN** 迁移工具解析到正确的数据库主机、端口、库名与迁移目录路径，且配置文件本身不包含明文生产密码

#### Scenario: 本地开发环境变量 APP_ENV=local 自动映射至有效迁移环境
- **WHEN** 环境变量设置 `APP_ENV=local` 且未显式传入 `-e` 参数加载迁移配置
- **THEN** 迁移配置的默认环境自动解析为有效开发环境，无需额外传参即可正常执行迁移与状态检查

#### Scenario: 真实 MySQL 隔离表验证分页、事务与事件回滚
- **WHEN** 在配置了 MySQL 服务容器的测试环境中运行集成测试套件
- **THEN** 系统使用测试专用临时表验证分页总数与纯关联数组结果、监听器异常引发的真实事务回滚、嵌套 savepoint 局部回滚以及外层提交后回调按序触发

### Requirement: Webman Console 集成 Phinx 迁移与填充命令
后端 CLI MUST 在 `webman/console` 下统一提供 `db:migrate`、`db:rollback`、`db:status`、`db:seed`、`db:make-migration` 与 `db:make-seed` 六条命令，直接复用 Phinx 原生命令能力与全部参数选项（`-e`、`-t`、`-d`、`-k`、`--dry-run`、`--fake`、`-s`、`-c`），默认定位项目 `phinx.php` 且不与 Webman 内置顶层 `status` 命令冲突。

#### Scenario: 通过 php webman list 发现全部 db:* 迁移与填充命令
- **WHEN** 在后端目录执行 `php webman list`
- **THEN** 命令清单包含 `db:migrate`、`db:rollback`、`db:status`、`db:seed`、`db:make-migration` 与 `db:make-seed`，且 Webman 内置 `status` 命令保持正常工作

#### Scenario: 通过 db:migrate、db:status、db:rollback 与 db:seed 执行真实数据库迁移与填充
- **WHEN** 在隔离测试环境通过 `php webman db:migrate -e testing`、`db:status -e testing`、`db:seed -e testing` 与 `db:rollback -e testing -t 0` 执行操作
- **THEN** 命令正确定位 `phinx.php` 完成建表、状态展示、填充与指定目标回滚，返回对应退出码且支持 `--dry-run` 等 Phinx 原生参数

#### Scenario: 通过 db:make-migration 与 db:make-seed 生成标准迁移或填充文件
- **WHEN** 开发者执行 `php webman db:make-migration <MigrationName>` 或 `php webman db:make-seed <SeederName>`
- **THEN** 命令按 `phinx.php` 配置路径在 `database/migrations/` 或 `database/seeds/` 下生成标准 Phinx 模板文件
