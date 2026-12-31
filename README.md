# 阿喵喵导演台 · Ximiao H3 Toolbox

在 ComfyUI 里用 MiniMax H3 做多镜头视频。先用工作流调好模型和采样，再到导演台里按幕、场、段安排镜头，逐段试草稿、挑版本、做精修，最后预览和拼接成片。

**阿喵喵导演台 v1.0.0-beta.32** · [安装与更新](#安装) · [示例工作流](workflows/) · [反馈问题](https://github.com/AraneaQwQ/ComfyUI-ximiao-H3-Toolbox/issues)

[beta.32 H3 片段分辨率修复 更新说明及安装包](https://github.com/AraneaQwQ/ComfyUI-ximiao-H3-Toolbox/releases/tag/v1.0.0-beta.32)

段落栏和检查器现在可以在同一位置反复展开和收起。

默认离线使用，可选通过第三方中转服务远程访问。整剧重跑时可自动采用新路线，旧版本仍可查看。

> 测试版。升级前请备份插件、工作流、素材库和剧集。首次启动可能在后台复制旧素材库，请预留磁盘空间。建议先在测试项目验证保存和重开。

## 第一次打开导演台

1. 在 ComfyUI 里跑通一份兼容的 H3 工作流，导出 **API 格式的 JSON**。仓库里的普通工作流 JSON 供画布打开，导入导演台前请先在画布中导出 API 格式。
2. 从「阿喵喵 H3 → 打开阿喵喵导演台」进入。也可以在当前 ComfyUI 地址后加上 `/api/amiaomiao_h3/director/app/`。第一次打开时书架为空，属于正常现象。
3. 导入工作流 API，新建剧集。先用一个短镜头验证提示词、参考素材和草稿，选好版本后再做精修。

## 两种常用做法

**多镜头编排**　把提示词 TXT 拖到输入框，或把包含 TXT、参考图、音频和视频的文件夹拖到段落卡片。多个镜头可以各放一个子文件夹，拖入父目录后预览对应关系，再选择新建或覆盖。撤销会恢复编排，已上传的素材会留在素材库。

**动作迁移**　新建剧集时选择「动作迁移」，从项目库选取视频切片，每个切片对应一段，主体角色可选。一镜到底可用「依次接续」，分镜素材可用「全部独立」。如果只想接续其中几段，在编排或总览里用 Ctrl 点选、Shift 连选即可。

## 生成与选片

- **统一参数**　在「剧集设置 → 生成设置」中分别覆盖时长、画幅与分辨率、精修倍率、参考图输入和采样步数。动作迁移可让每段时长跟随自己的 Video 1。关闭覆盖后恢复各段原有设置。
- **调整模型**　工作流支持时，可直接切换基础模型、配置两阶段 LoRA 和生成后的显存清理策略。由外部节点控制的参数请在工作流里调整。
- **选片与拼接**　在检查器比较不同版本，选为正片后到总览核对接续关系，再从右上角「预览成片」查看整条路线并导出。

模型、ComfyUI 和工作流依赖需要自行准备。不同工作流支持的控制项会有差异。反馈问题时请附上版本、复现步骤和脱敏报错，避免上传私人素材或密钥。

## 工具箱节点

双采草稿接续基于 0.4.0 的「片段选择／保存 v2」。选「只一采」和「接续前段」后，「跟随最新」按一采创建顺序继续接，已有成片也可作为一采接续源。可以在「一采草稿」页点击卡片固定前段。逐段保存草稿后，从前到后点「用这张做二采」。每张草稿接续它原来那张前段卡的二采。

### 功能

- Clip Bin 素材库：保存和选择镜头，支持普通卡与 Dual 双采样卡、接续和视频预览。
- 锁卡保护：单张或进入批量模式锁定、解锁；项目中有锁卡时不能删除整个项目。
- 「H3 参考素材」统一管理图片、视频和音频；「H3 参考生成视频（素材包）」可将素材包传给原生 H3 参考生成。
- 「H3 生成设置」与「H3 片段选择／保存 v2」支持单采、双采及接续工作流。
- [Motion Context V2](docs/motion-context-v2.md)：双采自动确定锁帧位置，一采、二采各自选择 Masked Hold 和 Geiru Drop。
- 「H3 视频裁切 V3」直接归档裁切片段；「H3 长视频拼接 V3」直接保存并预览成片，不需要连接额外的保存节点。详见 [V3 视频工作流](docs/VIDEO_WORKFLOW_V3.md)。
- 支持引导时间线、视频对比和工作流级界面配色。
- H3 提示词编写器：支持六区中文编排与原生输入、素材与主体引用、镜头模板，并新增「视频时长（秒）」输出。时长输出是秒数，不是帧数；原有输出顺序不变。
- 工具箱使用独立节点 ID、API 和素材目录，可与原插件共存。首次启动会在后台尝试复制旧素材库，已有同名目标项目不会覆盖。
- 界面与操作优化：升级了生成设置、参考素材、提示词、片段选择 v2、视频裁切 V3、长视频拼接 V3、两采 Sigma 及项目库弹窗界面；参考素材支持按标签筛选、一键开关备注栏、音频波形左右滑块微调裁切；四节点统一在左下角支持 50%–200% 卡片大小滑块；提示词支持拖动分隔条调宽素材栏；在 ComfyUI 设置的「显示与字体」中可调整字体与高分屏清晰度。
- 新增「【阿喵喵&熙云】H3双采接续工作流」，并修复了删改镜头后长视频拼接不自动更新及单独运行拼接/裁切节点时被误拦截的问题。

## 安装

已有 Git 安装可在插件目录执行 `git pull --ff-only`，再检查依赖。请勿同时加载两份 Toolbox。更新本版后须重启 ComfyUI 并按 `Ctrl + F5` 刷新。

需要支持 ComfyUI V3 API 的 ComfyUI 版本，以及该环境中的 Python。进入 ComfyUI 的 `custom_nodes` 目录执行：

```bash
git clone https://github.com/AraneaQwQ/ComfyUI-ximiao-H3-Toolbox.git
```

使用运行 ComfyUI 的 Python 安装本插件目录下的依赖：

```bash
python -m pip install -r ComfyUI-ximiao-H3-Toolbox/requirements.txt
```

便携版用户请使用便携版自带的 Python。安装后重启 ComfyUI，并在浏览器按 Ctrl+F5 刷新。节点位于 `Amiaomiao H3` 菜单或相应工具箱分类中。

云端部署时，请将 ComfyUI 的 input、output 目录配置为服务进程可写的持久卷。参考图片和音频写入 `input/amiaomiao-h3-refs/`；点击「保存库」或「保存改动」后，素材库索引写入 `output/amiaomiao-h3-segments/` 下的相应项目。上传后如需随工作流恢复卡片，也要保存工作流；将工作流保存在服务器上时，请同时持久化 ComfyUI 的 user 目录。

使用 MP4 预览或长视频拼接时，请在运行 ComfyUI 的机器上安装 FFmpeg，并保证 `ffmpeg` 和 `ffprobe` 能从 `PATH` 找到。详见上面的 V3 视频工作流文档。

打开普通工作流 JSON 时，Toolbox 会替换可识别的旧 ClipStream 和 Long Video Manager 节点，不扫描工作流目录，也不主动写回原文件。建议另存为新工作流；需要使用旧节点时，先在 ComfyUI 设置里关闭对应的升级开关。本功能不处理 API 格式的 JSON。

示例工作流见 [`workflows/`](workflows/)。

**[下载 v1.6 双采接续工作流（动作迁移优化） / Download dual-pass v1.6 JSON](https://raw.githubusercontent.com/AraneaQwQ/ComfyUI-ximiao-H3-Toolbox/main/workflows/Amiaomiao-H3-Dual-Pass-v1.6-Motion-Transfer.json)** · 阿喵喵Az & 熙云君

将 JSON 拖入普通 ComfyUI 画布即可加载。导演台如需 API 格式，请从画布另行导出。配套提示词工具见 [阿喵喵的 H3 Skill 集合](https://github.com/AraneaQwQ/Amiaomiao-H3-Skills)。

This dual-pass continuation workflow is optimized for motion transfer. Drop the JSON onto a standard ComfyUI canvas. If the Director needs API format, export a separate API JSON from the canvas. See [Amiaomiao H3 Skills](https://github.com/AraneaQwQ/Amiaomiao-H3-Skills) for prompt writing.

[H3 单采接续工作流（Toolbox 范例）](workflows/H3单采接续工作流（Toolbox范例）.json) 使用「H3 生成设置（单采）」和 Motion Context V2，默认采用 Masked Hold。导入后选择本机模型、填写提示词；第一段用「全新段落」，后续切到「接续前段」。依赖和端口说明见 [单采生成设置](docs/single-generation-settings.md)。

「h3 视频自动处理裁切+合并 v2」演示视频均分、按场景切分和从 Clip Bin 项目合并片段。需要 VideoHelperSuite 和 Depth Anything V2 节点包。导入后请在 `VHS_LoadVideo` 选择自己的视频；合并节点独立读取已有 Clip Bin 项目，请选择已归档片段的项目。

## 锁卡

每张 shot 可以单独锁定或解锁；锁定后仍可选作接续源。点击“批量锁定”显示勾选框，可勾选多张或全选后批量操作；退出模式会清空勾选。普通和 Dual Picker 分别显示各自类型，项目删除前需要解锁两类中的所有锁卡。锁定状态保存在项目目录内的 `.card_locks.json`。

## 许可证和来源

本项目按 GPL-3.0 发布，完整许可证见 [LICENSE](LICENSE)。ClipStream 所含上游项目及作者见 [ATTRIBUTION.md](ATTRIBUTION.md)；Long Video Manager 基于 [AraneaQwQ/H3-Long-Video-Manager](https://github.com/AraneaQwQ/H3-Long-Video-Manager)，包含 RAFOLIE 的贡献，其 MIT 许可证见 [LVM-MIT-LICENSE](LVM-MIT-LICENSE)。

导演台使用的 PrimeIcons 图标字体许可见 [LICENSE-PrimeIcons.txt](LICENSE-PrimeIcons.txt)。

## 开发者名单

- **[阿喵喵Az](https://space.bilibili.com/36380937)**（[B站主页](https://space.bilibili.com/36380937)）
- **[熙云君](https://space.bilibili.com/215190289)**（[B站主页](https://space.bilibili.com/215190289)）
