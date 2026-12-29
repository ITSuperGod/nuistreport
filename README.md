# 南信大实验报告工作台

面向 Windows 的本地实验报告生成桌面应用，使用 Electron 与 TypeScript。应用提供任务管理、材料导入与校对、四步报告工作流、工作流复用、批量模式、任务内浏览器、存储管理、教师模板 DOCX 保真导出，以及从 GitHub 仓库检查更新和按文件热更新。模型由用户自行配置，报告材料和任务数据保存在本机。

## 当前功能

- 新建、编辑和删除实验报告任务，维护课程与实验名称。
- 导入 PDF、DOCX、PPTX、TXT、Markdown、代码、图片等材料，支持预览、文本更正、用系统程序打开和移除。
- 在工作台内使用浏览器登录网站、导航页面，并把当前页面正文提取到任务材料。
- 四步可回看工作流：材料校对 → 提纲确认 → 正文草稿 → 定稿导出；每一步自动保存，可按意见重写提纲和草稿。
- 保存工作流并在后续任务中套用、导出和导入；支持手动添加范例、从文件导入范例、从当前任务正文导入范例。
- 教师模板 DOCX 保真导出：保留模板原有封面、个人信息、固定内容、表格、样式、页眉页脚与章节结构，只把定稿正文填入对应章节；模板内容缺失时可根据材料二次补全。
- 批量模式：多选教师模板和公共材料，按批次自动生成并导出报告，支持进度查看、失败原因展示和记录清理。
- 存储管理：查看总占用、各任务占用和输出目录，支持打开任务文件夹和删除任务。
- 在“模型设置”中配置 OpenAI 兼容接口、报告输出目录，以及更新源和自动检查。
- 使用 Electron safeStorage 在本机保护 API Key。
- 自动检查 GitHub 仓库更新，只下载有改动的文件，SHA-256 校验后写入热更新层，重启生效；支持恢复安装包内置版本。

图片原件会随任务保存在本地；不做图片 OCR 或图表数值识别。模型生成报告时，提取出的材料文本会发送至用户配置的模型服务。

## 开发

需要 Node.js 20 或更新版本。

```powershell
npm install
npm run electron:dev
```

只启动浏览器预览可运行 `npm run dev`；桌面桥接和本机文件选择需要 Electron。生产构建使用 `npm run build`，其中主进程通过 esbuild 打成自包含的 `dist-electron/main.cjs`。

## Windows 便携版与安装包

```powershell
npm run electron:pack       # 同时生成安装包和便携版
npm run electron:installer  # 只生成安装包
```

当前版本 `0.2.0` 的输出位于：

- 安装包：`release/实验报告工作台-0.2.0-安装包.exe`（可选择安装目录，创建桌面和开始菜单快捷方式，卸载时保留用户数据）
- 便携版：`release/实验报告工作台-0.2.0-便携版.exe`（免安装单文件）

两者都包含 Electron 运行时，无需安装 Python、Rust 或独立后端。首次打包需下载 Electron 运行时；之后可复用 npm 与 electron-builder 缓存。安装包/便携版本身仍是完整安装包，热更新用于安装后的版本迭代，用户无需在每次小版本更新时重新下载安装包。

软件图标使用 `build/icon.ico`（带圆角的透明底图标，由 `build/logo-source.png` 生成），界面中的品牌标识与 favicon 使用 `public/logo.png`。

## 从仓库自动更新与热更新

- 默认更新源（优先）：`https://api.github.com/repos/ITSuperGod/nuistreport/contents/updates/latest.json?ref=main`
- 备用更新源：`https://raw.githubusercontent.com/ITSuperGod/nuistreport/main/updates/latest.json`（默认源失败或被 GitHub API 限流时自动尝试）
- 更新仓库：`https://github.com/ITSuperGod/nuistreport`
- 应用启动约 3 秒后自动检查一次，之后每 6 小时检查一次；发现新版本时在界面顶部横幅和侧边栏提示，并可在弹窗中查看版本说明与本次需要下载的改动文件列表。
- 可在“模型设置 → 仓库更新与热更新”中关闭自动检查、填写自定义更新源（必须为 HTTPS，本机测试允许 `localhost`）或手动检查更新。
- 更新时逐个文件对比 SHA-256：只下载相对当前热更新层有变化的文件，未改动文件继续从安装包内置版本或旧热更新层复用；每个文件下载后都会校验大小与 SHA-256。
- 下载完成后写入 `%APPDATA%\nuist-report-studio\hot-updates\versions\<版本号>`，切换 `current.json` 指针后提示重启；重启时由 `electron/bootstrap.cjs` 优先加载热更新层中的主进程、预加载脚本和界面资源，加载失败会自动回退到安装包内置版本。
- 新的热更新层会累积此前已经生效的改动文件。例如 0.2.1 更新了主进程和界面，0.2.2 只改了界面，那么升级到 0.2.2 时主进程会从本地 0.2.1 热更新层继承，不会重复下载。
- 可在设置页点击“恢复内置版本”清理热更新文件并重启回安装包内置版本；应用启动后也会自动清理旧版本热更新层和失败的临时下载目录。

更新清单格式（`updates/latest.json`）：

```json
{
  "format": "nuist-report-hot-update",
  "schema": 1,
  "version": "0.2.0",
  "published_at": "2026-12-28T00:00:00.000Z",
  "notes": "本次更新说明",
  "repository": "https://github.com/ITSuperGod/nuistreport",
  "files": [
    {
      "path": "dist-electron/main.cjs",
      "sha256": "文件的 SHA-256",
      "size": 12345678,
      "url": "files/0.2.0/dist-electron/main.cjs"
    }
  ],
  "removed": []
}
```

`url` 可以是相对清单地址的相对路径，也可以是 HTTPS 绝对地址；客户端只允许更新 `dist/`、`dist-electron/` 和 `electron/preload.cjs`。

### 发布一个新版本

1. 修改代码，并把 `package.json` 中的 `version` 提升到更高的版本号（例如 `0.2.1`）。
2. 执行 `npm run build` 生成新的 `dist/`、`dist-electron/main.cjs` 与预加载脚本。
3. 执行更新清单生成命令，并填写更新说明：

   ```powershell
   $env:UPDATE_NOTES = "修复了若干问题并优化导出流程。"
   npm run update:prepare
   ```

   也可以使用 `npm run update:prepare -- --notes-file 发布说明.txt` 从文本文件读取说明。

4. 脚本会扫描待更新的受管文件，把新增/修改的文件复制到 `updates/files/<版本号>/`，未变化文件复用上一版本清单中的 URL，并更新 `updates/latest.json`。旧版本中已不存在于新版本的文件会记入 `removed`。
5. 提交并推送源码、`updates/latest.json` 和 `updates/files/` 到仓库 `main` 分支。已安装且内置版本不高于该版本的客户端会在下次检查时收到提示，并只下载相对自己当前热更新层有变化的文件。

说明：`0.1.0` 不含更新模块；用户安装一次 `0.2.0` 及之后的安装包后，后续版本即可通过热更新获得。如果只在本地修改了文件而没有推送到远端 `main` 分支，其他用户不会收到更新。

## 数据位置

任务、导入材料、草稿和设置保存在 Electron 用户数据目录中；Windows 默认位于 `%APPDATA%\nuist-report-studio`。热更新层位于该目录下的 `hot-updates/`，不会修改安装目录和任务数据。生成报告时，提取出的材料文本会发送至用户配置的模型服务。
