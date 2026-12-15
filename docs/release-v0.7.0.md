# Visual Tmux Client v0.7.0

## 更新内容

- **原生桌面应用正式发布**：`visual-tmux-desktop` 正式结束实验性阶段，随 GitHub Release 同步提供开箱即用的桌面安装包，无需再从源码编译：
  - **macOS (Apple Silicon / Intel, macOS 12+)**：`visual-tmux-desktop_0.7.0_darwin_arm64.zip`、`visual-tmux-desktop_0.7.0_darwin_amd64.zip`
  - **Ubuntu 24.04 (`amd64`)**：`visual-tmux-desktop_0.7.0_amd64.deb`（自动声明 GTK4/WebKitGTK 依赖、应用菜单图标与 AppArmor 规则）
- **统一版本注入与校验和**：桌面端二进制（`--version`）、安装包元数据（`Info.plist` / `DEBIAN/control`）与 4 个无头 Web 服务归档（`visual-tmux-client_0.7.0_<os>_<arch>.tar.gz`）使用一致的版本号，并统一纳入发布页的 `checksums.txt`（共 7 个归档）。
- **本地构建与文档更新**：新增 `make build-desktop` 与 `make package-desktop` 构建目标，更新中英文 README、[桌面使用与运维指南](desktop.md) 及发布流程文档。

## 安装与升级

### 桌面应用

- **macOS**：下载对应架构的 `.zip` 并解压，将 `Visual Tmux Client.app` 拖入 `/Applications`。当前版本使用 ad-hoc 签名（未经过 Apple Developer ID 公证），首次打开若遇到 macOS Gatekeeper 拦截，运行以下命令移除隔离属性后重新打开即可：
  ```sh
  xattr -cr "/Applications/Visual Tmux Client.app"
  ```
- **Ubuntu 24.04 (`amd64`)**：下载 `.deb` 后使用 `apt` 安装：
  ```sh
  sudo apt install ./visual-tmux-desktop_0.7.0_amd64.deb
  ```

### 无头 Web 服务

备份现有可执行文件和私有状态目录，替换对应平台的 `visual-tmux-client` 二进制并重启服务。在同一配置下切换桌面端与无头服务前，请先退出当前进程以释放主机状态锁。

## 已知说明

- macOS 桌面安装包当前采用 ad-hoc 签名，未经过 Apple Developer ID 公证，首次打开需按上述命令移除隔离属性。
- 代理设置只支持不需要账号密码的 SOCKS5 代理，不支持 HTTP 代理、按主机单独配置代理或 `~/.ssh/config` 中的 `ProxyJump` / `ProxyCommand`。详见 [代理说明](desktop.md#proxy-for-remote-hosts)。

## 发布步骤

版本更新通过 PR 合入主线并通过 CI 后，在对应主线提交上创建并推送 `v0.7.0` 标签。标签工作流会自动构建并验证 4 个无头归档与 3 个桌面安装包，核对统一校验和后发布 GitHub Release。[仓库发布流程](../CONTRIBUTING.md#release-process)
