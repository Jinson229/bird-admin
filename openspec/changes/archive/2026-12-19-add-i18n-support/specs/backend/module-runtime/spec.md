# backend/module-runtime Delta Specification

## MODIFIED Requirements

### Requirement: 模块清单注册与启动期完整性校验
后端启动流程 MUST 自动发现并校验所有已注册模块的声明清单（包含模块名称、层级、依赖列表、路由定义、权限码列表、事件监听器、可选 CLI 命令列表、可选 `menus` 菜单权限树声明及可选 `lang` 多语言目录路径），发现任何冲突、非法嵌套、无效语言目录、或路由/菜单权限码与模块 `permissions` 清单不一致时 MUST 在启动期直接报错中止，并将合法模块 CLI 命令、权限选项、菜单定义与模块语言目录按模块拓扑顺序暴露给运行基座、翻译装配器与自动同步命令。

#### Scenario: 合法模块清单启动加载
- **WHEN** 存在结构完整且无冲突的核心模块与业务模块清单（含可选 `lang` 语言目录）
- **THEN** 系统按确定性依赖拓扑顺序完成所有模块注册
- **AND** 模块声明的路由、权限码、事件监听器、可选 CLI 命令、可选菜单树定义与可选语言目录均在启动期一次性装配为只读元数据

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

#### Scenario: 模块显式声明合法菜单定义并通过权限码交叉校验
- **WHEN** 模块在 `module.php` 的 `menus` 字段声明满足父子类型嵌套矩阵的目录、菜单与按钮定义，其中每条菜单非空 `permission_code` 已在本模块或 `requires` 依赖模块的 `permissions` 中声明，且每条路由 `permission` 参数均已在本模块自身的 `permissions` 中声明
- **THEN** 启动期校验全部通过，注册表按模块拓扑与菜单父子拓扑顺序暴露只读菜单声明及权限码选项

#### Scenario: 菜单声明违规或路由/菜单引用未声明权限码导致启动失败
- **WHEN** 模块 `menus` 存在重复 `code`、缺失或成环 `parent_code`、违反父子类型嵌套矩阵（如目录绑 `permission_code`/下挂按钮、页面菜单下挂目录或菜单、按钮作根节点或父节点）、引用非本模块且非依赖模块的权限码，或路由 `permission` 未在本模块自身 `permissions` 中声明
- **THEN** 启动期完整性校验抛出 `ModuleConfigException` 并明确指出违规模块、菜单 `code`、路由或未声明权限码

#### Scenario: 模块声明无效多语言目录路径导致启动失败
- **WHEN** 模块清单的 `lang` 字段声明了非字符串值或指向不存在目录的路径
- **THEN** 启动期完整性校验抛出 `ModuleConfigException` 并明确指出违规模块与路径
