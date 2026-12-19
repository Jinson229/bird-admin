# backend/i18n Specification

## Purpose

定义后端多语言解析、请求级常驻内存隔离、共享与模块语言包只读聚合、显式翻译调用及按语言隔离的入参校验翻译契约，默认提供简体中文与英文两种语言。

## ADDED Requirements

### Requirement: 请求语言协商与常驻内存隔离
后端 HTTP 管道 MUST 在认证中间件之前解析请求头 `Accept-Language`，按权重与前缀归一化为受支持的内部语言标识（默认仅支持 `zh_CN` 与 `en`，未匹配或缺失时回退默认语言 `zh_CN`），并将结果绑定于当前请求生命周期上下文，在响应头返回规范化 `Content-Language`（`zh-CN` 或 `en-US`）。

#### Scenario: 按 Accept-Language 权重与前缀解析受支持语言
- **WHEN** 客户端携带 `Accept-Language: en-US,en;q=0.9,zh-CN;q=0.8` 或 `Accept-Language: zh-CN,zh;q=0.9` 发起请求
- **THEN** 请求上下文分别绑定 `en` 与 `zh_CN`
- **AND** 响应头 `Content-Language` 分别输出 `en-US` 与 `zh-CN`

#### Scenario: 缺失、非法或不受支持的语言头安全回退默认语言
- **WHEN** 客户端未携带 `Accept-Language`，或携带 `Accept-Language: fr-FR,de;q=0.8`、含路径字符的畸形值
- **THEN** 系统不报错且安全回退默认语言 `zh_CN`，响应头 `Content-Language` 输出 `zh-CN`

#### Scenario: 常驻内存连续请求间语言上下文完全隔离
- **WHEN** 同一常驻内存 Worker 进程连续处理 `Accept-Language: en-US` 的请求 A 与不带语言头的请求 B
- **THEN** 请求 A 使用 `en` 返回文案，请求 B 使用默认 `zh_CN` 返回文案，绝不残留请求 A 的语言状态

### Requirement: 共享与模块语言包启动期只读聚合与显式翻译
后端多语言基座 MUST 在启动期一次性只读加载共享基座语言包与各模块语言包（按 `common` 与各模块名隔离 domain），翻译入口 MUST 支持显式指定目标语言并默认读取当前请求语言上下文，支持参数占位替换与缺失键安全回退，且在运行时严禁修改全局静态默认语言状态。

#### Scenario: 按模块 domain 与参数占位返回目标语言文案
- **WHEN** 业务服务或异常渲染器在 `en` 或 `zh_CN` 请求上下文中请求指定 domain 与 key 的译文并传入占位参数
- **THEN** 系统返回对应语言的完整插值译文，且不改变其他并发或后续请求的默认语言

#### Scenario: 缺失目标语言译文时按回退链安全降级
- **WHEN** 请求某语言下尚未定义的译文键，或 CLI 无 HTTP 请求上下文调用翻译
- **THEN** 系统按配置的回退语言链回退（回退链亦缺失时返回原键名，不抛出致命异常），CLI 场景默认使用配置的默认语言 `zh_CN`

### Requirement: 按语言隔离的入参校验消息与字段属性翻译
后端独立校验器基座 MUST 为每种受支持语言提供相互隔离的校验翻译环境，复用校验组件内置语言包与项目自定义字段属性/消息译文，确保校验失败返回的 HTTP 422 顶层 `msg` 与字段级 `errors` 严格匹配当前请求语言。

#### Scenario: 同一校验器在中英文请求下分别返回对应语言 422 明细
- **WHEN** 客户端先后携带 `Accept-Language: zh-CN` 与 `Accept-Language: en-US` 提交缺少必填字段或越界分页参数的请求
- **THEN** 两次请求均返回 HTTP 422、`{ code, msg, data: null, errors }` 与 `X-Request-Id`
- **AND** 中文请求返回简体中文校验消息与中文字段名，英文请求返回英文校验消息与英文字段名，互不串语言
