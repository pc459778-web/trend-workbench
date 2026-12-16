# 多模型研判配置（本机）

多模型研判在本机服务端运行。浏览器只提交交易对和周期；模型 API Key 不会发送到浏览器，也不应提交到 Git。

## 当前接入范围

- 仅支持 USDT 加密交易对。
- 支持 5m、15m、1h、4h 周期。
- 至少配置 3 个可用模型；最多读取 5 个分析角色。
- 角色：trend（趋势）、momentum（动能）、levels（支撑阻力）、risk（风险）、challenger（反方质疑）。
- 当前适配 OpenAI-compatible Chat Completions 接口。每个服务商必须提供兼容的 endpoint、model 名称和 Bearer API Key。
- 5m/15m 会尝试附带 Binance USDⓈ-M 主动买卖量、OI 与资金费率；数据不可用时会明确标记，不会伪造补齐。1h/4h 不请求这组短周期合约数据。

## 在 Termux 设置

先按服务商文档取得 API endpoint、模型 ID 和 API Key。不要把真实 Key 发到聊天、写进配置文件或提交 Git。

在启动工作台的同一个 Termux shell 中设置环境变量（以下 Key 值仅为占位符）：

```sh
export TREND_AI_TREND_KEY='替换为趋势模型API_KEY'
export TREND_AI_MOMENTUM_KEY='替换为动能模型API_KEY'
export TREND_AI_LEVELS_KEY='替换为支撑阻力模型API_KEY'
export TREND_AI_RISK_KEY='替换为风险模型API_KEY'
export TREND_AI_CHALLENGER_KEY='替换为反方模型API_KEY'

export TREND_AI_MODELS='[
  {"id":"trend-1","role":"trend","endpoint":"https://你的服务商兼容地址/v1/chat/completions","model":"你的模型ID","apiKeyEnv":"TREND_AI_TREND_KEY","weight":1.2},
  {"id":"momentum-1","role":"momentum","endpoint":"https://你的服务商兼容地址/v1/chat/completions","model":"你的模型ID","apiKeyEnv":"TREND_AI_MOMENTUM_KEY","weight":1.0},
  {"id":"levels-1","role":"levels","endpoint":"https://你的服务商兼容地址/v1/chat/completions","model":"你的模型ID","apiKeyEnv":"TREND_AI_LEVELS_KEY","weight":1.0},
  {"id":"risk-1","role":"risk","endpoint":"https://你的服务商兼容地址/v1/chat/completions","model":"你的模型ID","apiKeyEnv":"TREND_AI_RISK_KEY","weight":1.3},
  {"id":"challenger-1","role":"challenger","endpoint":"https://你的服务商兼容地址/v1/chat/completions","model":"你的模型ID","apiKeyEnv":"TREND_AI_CHALLENGER_KEY","weight":1.1}
]'
```

随后在该 shell 中启动工作台。若工作台已运行，先正常停止并重新启动，使新环境变量生效。不要将上面的占位符原样当作真实 endpoint 或模型 ID 使用。

## 研判门槛

默认至少 3 个有效模型对同一方向形成不少于 75% 的方向一致度，且获胜方向加权置信度达到 68，才返回方向性共识；否则返回观望。模型置信度是主观证据置信度，不是历史胜率。

API Key 缺失、模型调用失败、行情证据不足或模型意见冲突时，不生成方向性共识。模型共识仍不是交易指令，后续必须经过工作台独立策略和风险规则。当前面板只展示研判结果，尚未把模型结果接入自动下单或推送信号。
