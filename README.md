# sillytavern-commandcode-header

给 SillyTavern 的 **Command Code Session Header** 扩展：为 Chat Completion 的 **Custom (OpenAI-compatible)** 请求注入 `CommandCode-Session-Id`，让每个聊天拥有稳定且独立的会话 ID。

Command Code 的 Provider API 从 2026-12-23 起要求 GOAT / Pro / Max 请求携带会话 ID，缺失会返回 `400 session_id_required`。官方说明：同一个会话的所有请求使用同一个值，下一个会话换新值；UUID 或不超过 256 个字符的 printable ASCII 均可。参见 [Provider API 文档的 Session ID 一节](https://commandcode.ai/docs/provider#session-id)。

## 功能

- **每个聊天固定（默认）**：进入聊天时生成一个 UUID v4，写入 ST 的聊天 metadata（`commandcode_session_id`）；该聊天内所有请求复用同一个值，新聊天自动生成新值，切回旧聊天恢复旧值。
- **全局随机**：所有聊天共用一个随机 UUID，可在面板点「随机换新」手动重置。
- **手动填写**：使用你填写的固定值，适合测试或与已有会话对齐。
- **保留已有 Custom Headers**：只替换 `CommandCode-Session-Id`（头名大小写不敏感），其他自定义请求头原样保留。
- **设置面板**：展示当前 Session ID；手动值不合法时提示原因，不会把非法值发出去。

## 注入的请求头

| 请求头 | 值 | 来源 |
| --- | --- | --- |
| `CommandCode-Session-Id` | UUID v4 或手动值 | 每个聊天固定 / 全局随机 / 手动填写 |

不注入 User-Agent 伪装、`x-cmd-zdr` 或请求级 ID。Command Code 的 Provider API 是通用 HTTP 接口，只需要会话标识；DSH 提供方在非 CLI 协议上发送的也是这一个头。

## 安装

### 方式一：从 URL 安装（推荐，仓库发布后）

打开 SillyTavern → **Extensions → Install Extension**，粘贴本仓库地址并确认安装，然后刷新页面。

### 方式二：手动复制

把整个 `sillytavern-commandcode-header/` 文件夹复制到：

```text
<SillyTavern>/data/default-user/extensions/sillytavern-commandcode-header/
```

多用户环境放到 `data/<用户名>/extensions/sillytavern-commandcode-header/`。重启或刷新 SillyTavern。下载安装的扩展会被 ST 挂载到 `/scripts/extensions/third-party/`，本扩展的相对 import 按该路径编写。

## 配置

1. Chat Completion 来源选择 **Custom (OpenAI-compatible)**。
2. Custom API URL 填 Command Code 的 Provider API 根地址：

   ```text
   https://api.commandcode.ai/provider/v1
   ```

3. 填入你的 Command Code API Key，模型填 Provider API 支持的模型 ID（例如 `deepseek/deepseek-v4.1-flash`）。
4. 打开 **Extensions** 面板，找到 **Command Code Session Header**，确认「启用」为勾选状态（默认开启）。

发送一条消息后，面板会显示当前聊天的 Session ID。

## 模式说明

| 模式 | 行为 | 适用 |
| --- | --- | --- |
| 每个聊天固定（默认） | 每个聊天生成一次 UUID，存入该聊天的 metadata，聊天内全部请求复用 | 日常使用；同一会话稳定、不同聊天隔离 |
| 全局随机 | 所有聊天共用一个 UUID，点「随机换新」重置 | 手动重置服务端会话关联 |
| 手动填写 | 使用输入框里的值，不自动改写 | 指定固定会话或调试 |

手动值要求：1–256 个可打印 ASCII 字符（`0x21–0x7E`，中间可含空格），首尾不能是空白。这与 DSH 提供方 `providerSessionId()` 的合法值校验一致；自动生成的 UUID 必然合法。

## 原理

扩展监听 `CHAT_COMPLETION_SETTINGS_READY` 事件，在 ST 组装完生成参数、即将发送前执行：

1. 仅处理 `chat_completion_source === 'custom'` 的请求。
2. 按当前模式取得或生成 Session ID。
3. 解析 `generate_data.custom_include_headers` 的 YAML，移除旧的同名 Session 头，写入本次 ID，再序列化回 YAML。
4. ST 服务端在 Custom 分支调用 `mergeObjectWithYaml()` 把这份 YAML 合并进发往上游的请求头。

每个聊天的 ID 存在 `chatMetadata.commandcode_session_id`，随聊天存档持久化；调用 `saveMetadataDebounced()` 保存。

## 已知限制

- 仅对 Chat Completion 的 **Custom (OpenAI-compatible)** 来源生效。Text Completion、非 custom 来源，以及把端点放在 `reverse_proxy` 里的非 Custom 调用（例如部分酒馆助手额外模型配置）不会注入，因为这些路径的 ST 服务端不会合并 `custom_include_headers`。
- 停用扩展时不会修改 `custom_include_headers`；如果其中原本写死了旧值，请求会继续发送旧值。
- 如果 `custom_include_headers` 不是合法 YAML 映射（或映射数组），扩展不会覆盖它，只会在浏览器控制台输出警告；此时请求不带注入的 Session ID。
- 每个聊天固定模式下，ID 跟着聊天 metadata 走。如果某个第三方分支/复制聊天功能把原聊天的 metadata 一起复制，新分支会沿用原 ID；ST 新建角色聊天时会清空 metadata 并生成新 ID。
- 本扩展只处理请求头格式，不修改账号、端点、模型或计费；请遵守 Command Code 的使用条款。

## 参考

- [Command Code Provider API 文档](https://commandcode.ai/docs/provider#session-id)
- DSH 提供方 `@mars-sea/dsh-commandcode-provider` 0.21.6（`lib/index.js` 中 `PROVIDER_SESSION_HEADER` 与 `providerSessionId()`）
- [dakkidaze/sillytavern-opencode-header](https://github.com/dakkidaze/sillytavern-opencode-header)：事件挂载与 ST 设置面板写法的参考

## 开发与测试

```sh
npm install
npm test
```

测试覆盖 UUID 生成、合法值校验、Custom Headers 的解析与合并、三种会话模式的存储行为、连续请求和切换聊天的端到端头注入，以及按 SillyTavern 的 `script.js` / `scripts/extensions.js` 导出结构加载 `index.js` 的入口冒烟。

## 文件

- `manifest.json`：扩展清单
- `index.js`：ST 事件绑定与设置面板
- `commandcode-session.js`：会话 ID 生成、校验、存储和请求头合并逻辑
- `style.css`：设置面板样式
- `tests/commandcode-session.test.mjs`：单元测试
