# H3 生成设置（单采）

「H3 生成设置（单采）」与原「H3 生成设置」共用时长、参考视频、画幅和像素量控件。单采面板只显示成片尺寸与实际长度，不提供二采倍率和二采宽高。原节点的端口和默认值不变。

- 「生成设置」接「H3 参考生成视频（素材包）」，并在参考生成节点选择「一采」。
- 范例把 FLOAT「视频时长（秒）」直连 Guide 时间轴的 `length_seconds`，修改时长后，无需运行就能看到时间尺更新。INT「length」是生成帧数，请勿接到 `length_seconds`。
- [H3 单采接续范例](../workflows/H3单采接续工作流（Toolbox范例）.json) 默认使用 Masked Hold。后置原始重叠恢复只对 Pinned 生效，音画裁切仍保留。

范例使用支持 MiniMax H3 的 ComfyUI，以及 rgthree-comfy、ComfyUI-ReservedVRAM、ComfyUI-KJNodes、ComfyUI-YCNodes-MiniMax-H3、ComfyUI-FeiHou-Toolbox 和 FFmpeg。模型和 LoRA 的路径以本机模型目录为准。范例不包含参考素材和提示词，请按需填入。
