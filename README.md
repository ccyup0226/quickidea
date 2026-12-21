# QuickIDEA

**极速启动、超低内存、零插件开箱即用的 JetBrains IDEA 风格开发工具**

> 用 **Rust 原生核心** + **Tauri v2 轻量原生桌面 / 本地单二进制服务** + **纯 TypeScript + CodeMirror 6（零重型前端框架）** 构建，专门面向 Java / Spring Boot 与多语言全栈开发者，彻底解决传统 IDE 吃内存和轻量编辑器“装插件太麻烦”的两大痛点。

---

## 为什么选择 Rust + Tauri（什么语言开发内存占用最少？）

在构建常驻型桌面 IDE 时，决定内存占用的核心在于**运行时是否有 GC（垃圾回收）开销**以及**是否捆绑完整浏览器内核**：

| 技术栈方案 | 典型冷启动 | 常驻内存 (RSS) | 说明 |
| --- | --- | --- | --- |
| **JVM (IntelliJ IDEA)** | 8–15 s | 1,500–3,000 MB | JVM 堆预留 + GC + 全量字节码加载，功能强大但极吃内存 |
| **Electron + Monaco (VS Code)** | 2–4 s | 400–900 MB | 内嵌完整 Chromium + Node 进程 + 大量第三方 JS 插件进程 |
| **Rust 核心 + Tauri v2 + CodeMirror 6 (QuickIDEA)** | **< 0.5 s** | **核心 ~20 MB / 桌面总计 ~80–120 MB** | Rust 零 GC 原生内存控制 + 复用系统 WebView（macOS WKWebView / Windows WebView2 / Linux WebKitGTK）+ 无 React/Monaco 膨胀 |

> 在编程语言层面，**C / C++ / Rust / Zig** 均无 GC 运行时，内存占用最低；其中 **Rust** 兼具零成本抽象、内存安全、原生并发与成熟的 `tree-sitter` / `portable-pty` / `tokio` / `tauri` 生态，是打造低内存现代 IDE 核心引擎的最优解。

---

## 彻底解决「装插件太麻烦」：全部原生内置

传统编辑器或轻量 IDE 打开 Java/Spring 项目时，往往要逐个安装语言包、Maven/Gradle 扩展、测试运行器、Spring 工具、HTTP 客户端、Git Blame、彩虹括号、数据库插件、格式化插件。**QuickIDEA 将这些能力全部原生内置在 Rust 核心中，打开项目即用（0 插件安装）：**

1. **零配置多语言 AST 引擎（Tree-sitter 原生内置）**
   - 原生支持 Java、TypeScript / JavaScript、Rust、Python、Go、JSON、YAML、XML、SQL、HTML、CSS。
   - **毫秒级全量索引**、**Ctrl+B / Ctrl+Click 跨文件定义跳转**、**Alt+F7 全工作区查找引用**、**Ctrl+Q 悬停文档**。
   - 静默探测本机已有 LSP（如 `jdtls`、`rust-analyzer`、`gopls` 等），绝不弹窗催促装插件。
2. **Java / Spring Boot 深度原生支持**
   - 自动识别 `pom.xml` / `build.gradle` / `application.yml`、Java 版本、Spring Boot 端口与依赖树。
   - **自动导包（Auto-Import）**与 **Alt+Enter 一键快速修复**（缺失类一键导包、未使用导入一键清理、`Ctrl+Alt+O` 优化导入）。
   - **Spring Endpoints & Beans 面板**：自动扫描所有 `@RestController` / `@GetMapping` / `@PostMapping` / `@DeleteMapping`，支持一键跳转源码或 **1 键导入内置 HTTP 客户端直接发请求**。
   - **代码行号槽绿色运行按钮（▶）**：在 `main()` 与 `@Test` 方法左侧直接显示运行按钮，零配置调用 `javac` / `java` 离线秒级编译运行与单元测试，异常堆栈支持点击直接跳回报错行。
   - **内置 QuickRebel 热部署引擎（原生替代 JRebel 插件）**：运行 Java / Spring 应用时自动编译注入内置 `-javaagent:quickrebel-agent.jar`（无需装 JRebel 插件或 License）。修改代码按 `Ctrl+S`（或 `Ctrl+F10`）即可触发 JVM `Instrumentation.redefineClasses` **毫秒级零重启字节码热替换**（保留内存数据与连接）；遇到新增方法/字段/路由等结构性变更时自动执行**亚秒级无缝热重启**，并在专属 **⚡ QuickRebel 面板（Alt+6）** 展示实时热更时间线与节省耗时。
   - **Alt+Insert 代码生成器**：一键生成 Getter/Setter、Constructor、`toString()`、`equals/hashCode()`。
   - **Shift+F6 全工作区安全重命名重构** 与 **Ctrl+Alt+L 内置零插件代码格式化**。
   - **IntelliJ 经典 Live Templates**：`psvm`、`sout`、`fori`、`iter`、`getm`、`postm`、`test` 等开箱即用。
3. **一体化高频研发工具箱（零外部插件）**
   - **Search Everywhere（双击 Shift）**：跨类、文件、符号、Spring 端点与 IDE 动作模糊搜索（支持驼峰首字母缩写如 `PC` → `ProductController`）。
   - **Find in Files（Ctrl+Shift+F）**：支持正则、大小写敏感与文件通配符过滤。
   - **内置 Git 客户端（Alt+9）**：分支切换、暂存/取消暂存、提交、彩色 Diff 视图、编辑器行号槽 Diff 标记、**行内 Git Blame**（告别 GitToolBox/GitLens）。
   - **内置真实 PTY 终端（Alt+F12）**：基于 `portable-pty` + `xterm.js`，直接打开系统交互式 Shell。
   - **内置 HTTP / REST 客户端（Ctrl+Alt+H）**：告别 Postman 与 REST Client 插件。
   - **内置 SQLite 数据库浏览器（Ctrl+Alt+D）**：自动发现项目中的 `.db`/`.sqlite` 文件、查看表结构、运行 SQL 并表格化展示结果。
   - **内置高频“必装小插件”替代**：彩虹括号、TODO/FIXME 追踪面板、JSON 实时校验与美化、实时状态栏 Rust 内存 HUD。

---

## 项目结构

```text
quickidea/
├── Cargo.toml                  # Rust Workspace 配置（开启体积与内存优化）
├── crates/
│   ├── quickidea-core/         # 纯 Rust 零插件 IDE 核心引擎（索引/智能/运行/Git/PTY/HTTP/SQLite/内存监控）
│   └── quickidea-server/       # 单二进制高速后端（Axum HTTP + WS + 静态 UI 托管）
├── src-tauri/                  # Tauri v2 跨平台原生桌面壳（macOS / Windows / Linux）
├── frontend/                   # 极轻量纯 TypeScript + Vite + CodeMirror 6 + JetBrains New UI CSS
└── examples/spring-demo/       # 内置可离线编译运行的 Java / Spring 风格示例项目（含 REST 服务、@Test、SQLite DB）
```

---

## 快速开始

### 1. 构建并运行（单二进制极速模式，支持浏览器访问 / 远程开发）

```bash
# 构建轻量前端与 Rust Release 二进制
npm --prefix frontend install
npm run build

# 启动 QuickIDEA（默认自动打开内置的 examples/spring-demo 示例项目，也可传入任意本地项目目录）
./target/release/quickidea ./examples/spring-demo --port 17890
```

### 2. 以 Tauri v2 原生桌面应用运行与打包

```bash
# 开发模式（原生窗口 + 共享嵌入式 Rust 核心）
npm run tauri:dev

# 打包跨平台原生安装包（macOS .dmg / Windows .msi / Linux .AppImage & .deb）
npm run tauri:build
```

### 3. 运行 Rust 核心单元测试

```bash
cargo test --workspace
```

---

## IntelliJ 经典快捷键一览

| 快捷键 | 功能 |
| --- | --- |
| `Double Shift` | Search Everywhere（搜类 / 文件 / 符号 / Spring 端点 / 动作） |
| `Ctrl+N` / `Ctrl+Shift+N` / `Ctrl+Alt+Shift+N` | 跳转类 / 跳转文件 / 跳转符号 |
| `Ctrl+E` / `Ctrl+Shift+E` | 最近打开文件与工具窗口 / 最近修改的文件 |
| `Ctrl+F12` | File Structure 弹窗（快速过滤跳转当前类的方法/字段） |
| `Ctrl+G` | Go to Line:Column（跳转到指定行与列） |
| `Ctrl+B` / `Ctrl+Click` / `F12` | Go to Definition（跨文件定义跳转） |
| `Ctrl+Alt+←` / `Ctrl+Alt+→` | 导航后退 / 前进 |
| `Ctrl+Shift+Backspace` | 跳转到上次编辑位置 |
| `Ctrl+Q` | Quick Documentation（快速文档弹窗） |
| `Alt+F7` | Find Usages（全工作区查找引用） |
| `Ctrl+Shift+F` / `Ctrl+F` / `Ctrl+R` | 全项目搜索 / 文件内查找 / 文件内替换 |
| `Alt+Enter` | Quick Fixes（自动导包、清理未使用导入、上下文意图） |
| `Shift+F6` / `Ctrl+Alt+V` | 全工作区重构重命名 / 提取局部变量 |
| `Ctrl+Alt+L` / `Ctrl+Alt+O` | 内置零插件格式化 / 优化并排序 Java 导入 |
| `Alt+Insert` | Generate Code（Getter/Setter / 构造器 / toString / equals） |
| `Ctrl+W` / `Ctrl+Shift+W` | 语义扩大选区 / 缩小选区 |
| `Ctrl+D` / `Ctrl+Y` | 复制选中或当前行 / 删除当前行 |
| `Ctrl+Shift+↑↓` / `Alt+Shift+↑↓` | 上下移动当前代码行 |
| `Shift+Enter` / `Ctrl+Alt+Enter` | 下方 / 上方新开缩进行（不截断当前行） |
| `Ctrl+Shift+Enter` | 智能补全当前语句（自动补 `;` 或 `{ }`） |
| `Ctrl+Shift+U` / `Ctrl+Shift+J` | 大小写切换 / 智能合并行 |
| `Ctrl+/` / `Ctrl+Shift+/` | 切换行注释 / 切换块注释 |
| `F2` / `Shift+F2` | 跳转到下一个 / 上一个错误或警告 |
| `Shift+F10` / `Ctrl+F9` | 一键运行（自动注入 QuickRebel） / `javac` 编译检查 |
| `Ctrl+F10` | **QuickRebel 零重启热替换（内置 JRebel）** |
| `Alt+1` / `6` / `7` / `8` / `9` / `F12` | 项目树 / QuickRebel / 结构 / Spring 端点 / Git / 终端 |
