# 多模型研判配置（零 API 费用本地模式）

多模型研判默认且目前仅允许本机模型。默认 `TREND_AI_MODE=local`；远程 HTTPS 模型服务会被拒绝，不会自动切换到付费 API。Ollama 的 OpenAI-compatible Chat Completions 接口可直接接入，无需 API Key。

## 当前接入范围

- 仅支持 USDT 加密交易对；研判周期为 5m、15m、1h、4h。
- 完整多模型辩论至少需要 3 个真实、不同的模型 ID，并基于同一行情快照分析。
- 角色：trend（趋势）、momentum（动能）、levels（支撑阻力）、risk（风险）、challenger（反方质疑）。
- 仅接受 loopback 地址：`127.0.0.1`、`localhost`、`::1`。默认 Ollama 地址为 `http://127.0.0.1:11434/v1/chat/completions`。
- 本地模型 API 调用费用按 0 USD 计；这不代表手机算力、电量或散热成本为零。
- 若模型未安装、服务未启动、调用失败或超时，系统会返回不足/观望，不会调用远程付费服务补位。
- 多模型身份按真实模型 ID 区分；同一模型换角色或别名不算多个独立模型。

## 在本机准备 Ollama

先在实际运行模型的设备上安装 Ollama，并启动服务；再按 Ollama 的模型库选择并下载至少 3 个不同模型。**注意：REDMI K80 是 Android 设备，Ollama 官方桌面运行方式不能直接视为 Termux 可用方案**；Android 上能否运行取决于适配版本、内存、散热和模型量化，必须先实测。也可使用在 Termux 中自行构建的 llama.cpp OpenAI-compatible server，但这不是本项目已经验证过的安装步骤。模型名称必须与本机实际安装的名称完全一致。下面的名称仅为配置格式示例，不保证适合 REDMI K80 的内存或散热能力：

```sh
ollama pull qwen2.5:3b
ollama pull llama3.2:3b
ollama pull gemma2:2b
```

如果设备资源不足以同时运行多个模型，不要勉强在手机上运行。可以在自己的电脑上运行模型，但当前安全配置只允许工作台所在设备的 loopback 地址，因此手机工作台暂时不能直接连接另一台电脑上的模型；跨设备安全接入需要单独开发并显式启用。单个模型可用于本地辅助分析，但不能宣称为多模型独立共识。

## 配置工作台

在启动工作台的同一个 shell 中设置：

```sh
export TREND_AI_MODE=local
export TREND_AI_MODELS='[
  {"id":"trend-local","role":"trend","endpoint":"http://127.0.0.1:11434/v1/chat/completions","model":"qwen2.5:3b"},
  {"id":"momentum-local","role":"momentum","endpoint":"http://127.0.0.1:11434/v1/chat/completions","model":"llama3.2:3b"},
  {"id":"levels-local","role":"levels","endpoint":"http://127.0.0.1:11434/v1/chat/completions","model":"gemma2:2b"},
  {"id":"risk-local","role":"risk","endpoint":"http://127.0.0.1:11434/v1/chat/completions","model":"qwen2.5:3b"},
  {"id":"challenger-local","role":"challenger","endpoint":"http://127.0.0.1:11434/v1/chat/completions","model":"llama3.2:3b"}
]'
```

注意：上面的 5 个角色示例只使用了 3 个不同模型 ID。它们只能形成 3 个独立模型身份，不会被计作 5 个模型。若设备只能安装一个模型，完整辩论不会通过最低独立模型数门槛。

不要配置远程 API Key。不要把密钥发到聊天或提交到 Git。服务端 `/api/ai-status` 会报告 `mode: local-only` 与 `allowRemoteModels: false`，不会返回密钥。

## 研判门槛与安全边界

服务端使用独立分析、交叉质疑、中央裁决，并结合短周期能量、支撑/压力区、高周期方向与独立风险规则。模型置信度是主观证据置信度，不是胜率。

**入场硬门槛仍保持关闭。** 预测日志目前保存在浏览器本地，尚未安全同步给服务端；因此服务端无法核实预测日志的触发K线、入场区间和当前价格状态。缺少这些证据时，辩论结果只能用于研究和观望，不会批准入场。

模型意见冲突、证据不足、模型未启动或调用失败时保持观望。不会自动下单，也不会把模型意见直接当作交易信号。
