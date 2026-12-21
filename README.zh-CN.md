# Visual Tmux Client

简体中文 | [English](README.md)

**Visual Tmux Client (VTC)** 是一个轻量级、自托管的 `tmux` 可视化客户端，支持通过浏览器或原生桌面窗口统一管理本地与多台远程 SSH 主机上的会话与文件。Vue 3 + xterm.js 前端直接嵌入单个 Go 二进制中，除 `tmux`（以及远端 SSH/SFTP）外无其他运行时依赖。

## 核心特性

- **会话与终端**
  - 支持单会话及批量查看、创建、重命名、排序/置顶与销毁 `tmux` 会话（支持中文等 Unicode 会话名，最长 64 字符）。
  - 基于 xterm.js 的完整终端，支持鼠标滚轮翻页、字号调节、全屏、后台输出高亮提示与断线自动重连。
  - 自动应用会话保留策略（`exit-unattached off`、`destroy-unattached off`、`remain-on-exit failed`），断开浏览器或重启服务不会销毁会话。
- **多主机与代理**
  - 在同一工作区管理本地主机与多台远程 SSH 主机，各主机拥有独立会话空间、连接池与 Keepalive 心跳。
  - 支持 SSH 密码与私钥（ed25519 / RSA / ECDSA，支持密钥口令）认证，并强制实行首次使用信任（TOFU）主机公钥指纹固定。
  - 可在 **设置** 中配置统一 SOCKS5 代理，覆盖所有远程 SSH/SFTP 连接，并自动以标准代理环境变量注入新建的本地终端会话。
- **文件管理器**
  - 支持本地与远程 SFTP 文件浏览、多标签编辑、Markdown/图片预览，以及新建、重命名、删除、下载操作。
  - 默认打开当前活动窗格的工作目录，支持将文件路径一键插入终端输入行。
- **双语界面与桌面端**
  - 内置简体中文 / 英文界面及双语 `tmux` 使用指南。
  - 提供原生桌面应用（`visual-tmux-desktop`）与无头 Web 服务（`visual-tmux-client`）两种形态。

## 运行要求

- **运行环境**：macOS 或 Linux，`tmux` 3.3+（测试版本 3.7b/3.8），现代浏览器（或桌面端原生 WebView）。
- **源码构建**：Go 1.26.3+（桌面端固定 1.26.10）与 Node.js 24+。

## 快速开始

### 桌面应用模式（`visual-tmux-desktop`）

桌面版使用 Wails v3 原生窗口承载相同的 Vue 前端与 Go 后端，并在本地回环自动完成鉴权登录。可直接从 [Releases](https://github.com/AK12-Official/visual-tmux-client/releases) 页面下载对应平台的安装包：

- **macOS（`arm64` / `amd64`，macOS 12+）**：下载 `visual-tmux-desktop_<version>_darwin_arm64.zip`（Apple Silicon）或 `visual-tmux-desktop_<version>_darwin_amd64.zip`（Intel），解压后将 `Visual Tmux Client.app` 移入 `/Applications`。
  - 当前发布包使用 ad-hoc 签名，未经过 Apple Developer ID 公证。若首次打开被 macOS Gatekeeper 拦截，运行以下命令移除隔离属性后重新打开即可：
    ```sh
    xattr -cr "/Applications/Visual Tmux Client.app"
    ```
- **Ubuntu 24.04（`amd64`）**：下载 `visual-tmux-desktop_<version>_amd64.deb`，使用 `apt` 安装以自动配置 GTK4/WebKitGTK 依赖及 AppArmor 规则：
  ```sh
  sudo apt install ./visual-tmux-desktop_<version>_amd64.deb
  ```

更多配置、源码编译、AppArmor 及平台细节请参阅 [docs/desktop.md](docs/desktop.md)。

### Web 服务模式（`visual-tmux-client`）

从 [Releases](https://github.com/AK12-Official/visual-tmux-client/releases) 页面下载对应平台的压缩包或从源码编译，然后启动：

```sh
./visual-tmux-client
```

默认监听 `http://127.0.0.1:7690`，启动时会在终端打印访问地址与 Bearer Token。

```sh
# 指定固定 Token
VISUAL_TMUX_CLIENT_TOKEN="$(openssl rand -base64 32)" ./visual-tmux-client

# 指定自定义 YAML 配置文件
./visual-tmux-client --config configs/visual-tmux-client.example.yaml
```

> **终端选中与复制提示**：由于 VTC 默认开启 tmux 鼠标模式以支持滚轮滚动，在 macOS 上请按住 **`Option` + 鼠标左键拖拽**（再按 **`Cmd+C`**），在 Linux/Windows 上按住 **`Shift` + 拖拽**（再按 **`Ctrl+C`** 或 **`Ctrl+Shift+C`**）进行本地文本选中与复制。

## 配置说明

配置按以下优先级覆盖：**命令行参数** → **环境变量** → **YAML 配置文件**（`--config`、`VISUAL_TMUX_CLIENT_CONFIG` 或 `./visual-tmux-client.yaml`）→ **内置默认值**。

完整注释版配置模板见 [configs/visual-tmux-client.example.yaml](configs/visual-tmux-client.example.yaml)。

### 命令行参数

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-addr` | `127.0.0.1:7690` | HTTP 监听地址（`host:port`，仅服务模式） |
| `-config` | `""` | YAML 配置文件路径 |
| `-version` | `false` | 打印版本信息并退出 |

### 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `VISUAL_TMUX_CLIENT_CONFIG` | 未设置 | YAML 配置文件路径 |
| `VISUAL_TMUX_CLIENT_ADDR` | `127.0.0.1:7690` | HTTP 监听地址（`host:port`，桌面模式由应用托管） |
| `VISUAL_TMUX_CLIENT_TOKEN` | 启动时随机生成 | 认证用共享 Bearer Token（桌面模式由应用托管） |
| `VISUAL_TMUX_CLIENT_ORIGIN` | 同源校验 | 允许的 WebSocket 来源（如 `https://tmux.example.com`，桌面模式由应用托管） |
| `VISUAL_TMUX_CLIENT_TMUX_PATH` | 从 `PATH` 查找 | `tmux` 可执行文件路径 |
| `VISUAL_TMUX_CLIENT_HOSTS_STATE_DIR` | `<系统用户配置目录>/visual-tmux-client` | 存放 `hosts.db`、`master.key`、`owner.lock` 的状态目录 |
| `VISUAL_TMUX_CLIENT_HOSTS_MASTER_KEY_FILE` | `<state_dir>/master.key` | 用于加密主机凭据的 32 字节 AES-256-GCM 主密钥路径 |

## 运维与安全要点

- **会话保留**：VTC 会在所连 tmux 服务上设置全局 `exit-unattached off`、`destroy-unattached off`、`remain-on-exit failed`（已有会话/窗口级配置优先）。程序异常退出后可在 tmux 中通过 `Ctrl+b :` 运行 `respawn-pane` 重启窗格。
- **文件访问边界**：配置 `files.enabled: false` 可同时关闭本地与远程文件管理器；`/proc`、`/sys`、`/dev` 在两种模式下均始终拒绝访问。本地操作默认沿用运行用户的系统权限（可通过 `files.roots` 限定目录），远程主机基于 SSH 用户权限通过 SFTP v3 访问。
- **安全与数据持久化**：VTC 采用单管理员 Bearer Token 模型，连接终端前兑换 30 秒单次有效的 WebSocket 票据。`hosts.db` 中的远程凭据由 `master.key` 加密保存，**请务必成对备份这两个文件**，容器部署时需持久化挂载 `state_dir`。如需对外网暴露，请务必前置 HTTPS 反向代理、使用强 Token 并配置精确的 `origin`（详见 [SECURITY.md](SECURITY.md)）。

## 构建与开发

```sh
make build           # 构建前端并编译 hub/visual-tmux-client
make build-desktop   # 构建前端并编译 ./visual-tmux-desktop（需要 CGO）
make test            # 运行前端测试、Go 测试与 go vet
make lint            # 运行 golangci-lint（v2.13.2）
make fmt             # 格式化 Go 源码
make package         # 在 release/ 目录生成 Web 服务发布包
make package-desktop # 在 desktop-packages/ 目录生成原生桌面安装包
make clean           # 清理构建产物
```

多平台打包示例：

```sh
TARGETS="darwin/arm64 darwin/amd64 linux/arm64 linux/amd64" make package
```

## 目录结构

```text
hub/cmd/visual-tmux-client/   Web 服务主入口
hub/cmd/visual-tmux-desktop/  原生桌面端入口（Wails v3）
hub/internal/app/             应用组装根与优雅停机
hub/internal/auth/            Bearer Token 鉴权与一次性 WebSocket 票据
hub/internal/config/          YAML / 环境变量 / CLI 参数加载器
hub/internal/desktop/         桌面窗口桥接、偏好设置与下载管理
hub/internal/files/           本地文件管理器与根目录边界隔离
hub/internal/host/            多主机 SSH 注册中心、连接池、TOFU、SFTP 与 SOCKS5 代理
hub/internal/session/         会话领域模型、名称校验与业务服务
hub/internal/terminal/        终端输出背压缓冲与连接 Pump
hub/internal/tmux/            tmux 命令封装、PTY 附加与 UTF-8 / 环境处理
hub/internal/transport/       HTTP REST API、SPA 静态托管与 WebSocket 传输层
hub/web/                      Vue 3 + TypeScript + xterm.js 前端
configs/                      YAML 配置模板
docs/                         桌面端文档与发布说明
```

## 参与贡献与许可证

欢迎提交 Issue 和 Pull Request，详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。

基于 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) 许可 © 2026 AK12-Official 及贡献者。
