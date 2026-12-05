# Spec Delta

## MODIFIED Requirements

### Requirement: 模块清单注册与启动期完整性校验
后端启动流程 MUST 自动发现并校验所有已注册模块的声明清单（包含模块名称、层级、依赖列表、路由定义、权限码列表、事件监听器及可选的 CLI 命令列表），发现任何冲突或非法声明时 MUST 在启动期直接报错中止，并将合法模块 CLI 命令按模块拓扑顺序暴露给 `webman/console` 入口自动注册。

#### Scenario: 合法模块清单启动加载
- **WHEN** 存在结构完整且无冲突的核心模块与业务模块清单
- **THEN** 系统按确定性依赖拓扑顺序完成所有模块注册
- **AND** 模块声明的路由、权限码、事件监听器与可选 CLI 命令均在启动期一次性装配为只读元数据

#### Scenario: 重复模块名导致启动失败
- **WHEN** 两个模块声明了相同的模块名称
- **THEN** 系统在启动期抛出配置异常并拒绝启动

#### Scenario: 重复路由或重复权限码导致启动失败
- **WHEN** 两个模块注册了相同的 HTTP 方法与路径组合，或声明了相同的权限码
- **THEN** 系统在启动期抛出冲突异常并明确指出冲突项

#### Scenario: 无效监听器声明导致启动失败
- **WHEN** 模块清单中声明的事件监听器类不存在或目标方法不可调用
- **THEN** 系统在启动期抛出异常并拒绝完成装配

#### Scenario: 模块显式声明合法 CLI 命令并在 Console 自动注册
- **WHEN** 模块在 `module.php` 的 `commands` 字段声明有效的非抽象 Symfony Console 命令类且执行 `php webman list`
- **THEN** 注册表校验通过且 `webman` CLI 入口自动注册该命令使其可执行

#### Scenario: 无效或重复模块 CLI 命令声明导致启动校验失败
- **WHEN** 模块清单的 `commands` 字段声明不存在的类、抽象类、非 Symfony Console Command 子类、缺少命令名的类或与已有模块命令重名的类
- **THEN** 启动期完整性校验抛出 `ModuleConfigException` 并明确指出违规模块与命令类
