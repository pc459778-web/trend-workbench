# 短周期趋势策略研究矩阵（只读研究版）

> 状态：研究规格，不是实盘策略。不得调用下单接口、不得要求交易密钥。所有新信号先进入历史回放与模拟验证。

## 目标

在现有多交易所行情和多周期分析之上，补充 5m / 15m / 1h 的短周期候选信号；以 1h / 4h 作为方向与环境过滤。目标是提高可解释的机会发现率，而不是增加无效提醒频率。

## 从 Senpi 开源模板提取的可迁移思路

只借鉴可验证的信号逻辑，不依赖 Senpi MCP、Hyperliquid runtime、钱包或执行层：

| 模板 | 可研究逻辑 | 工作台中的用途 | 主要失效环境 |
|---|---|---|---|
| Hawk | 7日区间突破，并要求4h领先交易者方向一致 | 长周期区间突破的背景过滤，不直接作为短线触发 | 区间假突破、市场广度/方向数据缺失 |
| Badger | 突破前观察 OI 上升，要求高周期方向确认 | OI 增量 + 价格突破的确认因子 | OI 时间戳错位、合约换算不一致、价格横盘时 OI 单独上升 |
| Hare | BTC/ETH 高流动性时段的小时内动能脉冲；成交量覆盖成本；频率受限 | 5m/15m 动能脉冲研究，增加时段和成本过滤 | 低流动性、手续费/滑点吞噬优势、非活跃时段 |
| Kite | 4h 结构破位，15m 回撤至 0.618 区域，0.786 失效位，RSI 背离确认 | 结构突破后的回踩入场候选 | 过度拟合斐波位、结构识别滞后 |
| Salmon | RSI(14) 超卖/超买后必须反向穿越并有价格反转确认 | 震荡/弱趋势环境的反转候选；禁止接飞刀 | 强趋势持续扩张时逆势信号失效 |

参考：Senpi-ai/senpi-skills 的策略说明与源码。上述模板依赖各自的数据、风控与运行时，不能将其宣传为已经在本工作台复现或验证。

## 信号族与触发约束

### A. 趋势回踩延续（优先研究）
- 环境：1h 与 4h 方向不冲突；趋势强度和波动率处于可交易区间。
- 触发：5m/15m 回踩短均线带或前突破区后，收盘重新站回/跌回趋势方向。
- 能量确认：相对成交量、主动买卖额差（若数据源提供）、MACD 柱体变化至少两项支持。
- 失效：回踩结构低/高点被收盘有效破坏，或高周期方向反转。

### B. 区间突破—回踩确认
- 环境：先识别压缩区间；突破必须以已收盘 K 线确认。
- 触发：突破区间边界后回踩不重新进入区间，并出现方向性成交量。
- OI：只有在时间戳语义已验证、币种/合约单位已统一时才纳入；价格上涨且 OI 上升只能解释为新增持仓参与，不能单独推断净多。
- 失效：收盘重新进入区间，或突破后成交量/动能快速衰减。

### C. 动能脉冲
- 环境：优先高流动性标的与可验证活跃时段；先做 BTC/ETH 基准。
- 触发：短周期收益/斜率加速、相对成交量放大、主动成交方向一致；至少等当前触发周期收盘。
- 成本门槛：预期波动空间必须显著覆盖手续费、点差和保守滑点估计。
- 失效：脉冲后快速反包、量能背离或短周期结构被破坏。

### D. RSI 反转（仅在非强趋势环境）
- 触发：RSI 离开极值区并反向穿越阈值，同时出现确认反转的收盘 K 线。
- 禁止：RSI 仍在极值区继续恶化时提前抄底/摸顶。
- 失效：反转 K 线极值被收盘突破，或高周期趋势重新加速。

### E. 结构破位 + 回撤（SMC/摆动结构）
- 触发：先确认已收盘的结构破位，再等待回撤；结构极值/波段定义必须只使用当时已知 K 线。
- RSI 背离只作确认，不可替代结构条件。
- 失效：结构失效位被收盘穿越；若结构样本不足则不输出信号。

## 行情能量解释矩阵

| 价格 | OI | 成交/主动流 | 解释（不是方向结论） |
|---|---|---|---|
| 上涨 | 上升 | 买方主动额占优 | 上涨伴随新增持仓与买方主动性，趋势确认候选 |
| 上涨 | 下降 | 买方主动额占优 | 可能是空头回补；需观察持续性，不能等同新增多头 |
| 下跌 | 上升 | 卖方主动额占优 | 下跌伴随新增持仓与卖方主动性，趋势确认候选 |
| 下跌 | 下降 | 卖方主动额占优 | 可能是多头平仓/去杠杆；需防止追空末端 |
| 价格横盘 | OI 快速上升 | 主动流分歧 | 持仓堆积/潜在挤压风险，等待方向确认 |

资金费率用于识别拥挤度，不单独作为入场方向。清算数据只有在来源、时间戳、币种口径明确时才显示；缺失时不以估算值补齐。

## AI 评分与风险输出

先执行硬门槛，再评分。任何数据质量硬门槛失败都输出“观察/不可评分”，不能用高分抵消。

建议评分维度（总分 100，分数不是胜率）：
- 高周期方向一致性：20
- 结构质量（趋势/突破/回踩）：20
- 动能与相对成交量：20
- 主动买卖流/订单流：15（缺失时标记缺项，不伪造）
- OI 与资金费率上下文：15（仅通过时间戳与合约口径校验后启用）
- 交易成本与流动性：10

输出必须包含：方向、周期、触发价/区域、结构失效位、风险距离、目标区间（基于结构/波动率）、风险回报比、数据来源与时间、缺失字段、冲突证据、置信等级。分数不得被表述为胜率或收益保证。

## 数据与回放验收

1. 只使用已完成 K 线作为触发输入；禁止未来数据、重绘摆动点和前视偏差。
2. 多交易所数据分别存储来源标签；跨所校验只用于识别偏差，不拼接成虚构的单一成交量。
3. OI 时间戳必须标注 candle_open / candle_close / unknown；unknown 不参与价格/OI 同步评分。
4. 每个候选信号向后观察 12 根完整触发周期 K 线；记录 MFE、MAE、先触止盈/止损、超时、手续费与滑点敏感性。
5. 若止盈与止损落在同一根 K 线，使用同源更低周期数据判断先后；无法判断时标记 ambiguous，不猜测。
6. 分开统计每个信号族、币种、周期、市场状态；报告样本数和置信区间。样本不足时明确“证据不足”。
7. 与简单基准（无信号/趋势持续/随机同频入场）比较，避免只报告策略自身的命中率。
8. 先影子运行和回放，再决定是否接入提醒；本研究文档不授权实盘执行。

## 建议的实施顺序

1. 先补充回踩延续、突破回踩、动能脉冲三类候选检测。
2. 接入并验证主动买卖成交额字段；缺失时明确降级。
3. 用现有只读 OI/资金费率接口做时间戳与口径校验，暂不将 OKX 未确认时间戳用于评分。
4. 增加分信号族的 12 根 K 线前瞻验证与成本敏感性报告。
5. 通过回放验收后，才考虑将高质量候选纳入多币种提醒。

## 参考

- https://github.com/Senpi-ai/senpi-skills
- https://github.com/Senpi-ai/senpi-skills/tree/main/strategies/hawk
- https://github.com/Senpi-ai/senpi-skills/tree/main/strategies/badger
- https://github.com/Senpi-ai/senpi-skills/tree/main/strategies/hare
- https://github.com/Senpi-ai/senpi-skills/tree/main/strategies/kite
- https://github.com/Senpi-ai/senpi-skills/tree/main/strategies/salmon


## 首轮合约能量数据接入（Binance USDⓈ-M）

当前工作台已加入只读的 Binance USDT 永续合约数据适配器，并通过本机服务的 `/api/perpetual-metrics` 暴露给 5m/15m 自选监测：

- `GET /fapi/v1/klines`：仅读取已收盘合约K线；主动买入基础币量取字段 `[9]`，主动卖出量按总量 `[5]` 减主动买入量计算。按K线开盘时间与主图时间戳精确匹配。
- `GET /futures/data/openInterestHist`：读取 `sumOpenInterestValue`，作为美元计价的未平仓价值；保留交易所周期结束时间语义，只在与目标K线收盘边界相差不超过30秒时参与计算。
- `GET /fapi/v1/premiumIndex`：读取当前 `lastFundingRate` 与 `nextFundingTime`。资金费率用于提示持仓成本/拥挤风险，不独立决定方向。
- 现货OHLCV仍来自主图标注的现货行情源；合约成交流、OI和资金费率以独立来源证据加入，绝不把合约成交量覆盖现货成交量。
- 任一端点缺失、格式错误或时间未对齐时，只返回可用部分并降低证据覆盖度；不伪造数据，不将缺失字段归一化成满分。

- Cross-symbol batch replay reports pooled trade-count/win-rate/average-R/profit-factor only as descriptive aggregate evidence. Drawdown is never calculated by interleaving independent symbols into one synthetic equity curve; the UI reports the highest drawdown among the separate strategy × symbol × interval groups. Datasets with fewer than 42 completed candles are explicitly skipped because the historical scanner needs a 30-bar prefix plus a 12-bar forward window.

**当前限制：** Binance USDⓈ-M 与 OKX USDT-SWAP 均有只读数据适配入口；Binance是默认来源。OKX历史OI与合约主动成交量已有适配代码，但仍需实机/真实API验收。OKX预测费率与最近结算费率分开处理，只将 `settFundingRate` 映射到与 Binance `lastFundingRate` 一致的字段。历史策略回放已有引擎，但跨币种真实数据实测表现报告仍未完成。当前评分是证据一致性分数，不是胜率。


### OKX USDT-SWAP adapter (read-only historical evidence)

- The local `/api/perpetual-metrics` endpoint accepts `venue=okx`; omitted venue remains Binance for backwards compatibility.
- OKX instrument IDs are mapped from the app's USDT symbol format (for example `BTCUSDT` → `BTC-USDT-SWAP`).
- Public candles are accepted only when OKX `confirm=1`; unconfirmed bars are excluded.
- The public funding-rate endpoint exposes both `fundingRate` (forecast for the upcoming settlement) and `settFundingRate` (rate used for the current/most recent settlement). Only `settFundingRate` is mapped to the shared `fundingRate` field so it is semantically comparable with Binance `lastFundingRate`; forecast-only responses are treated as missing evidence.
- Historical contract open interest is read from `/api/v5/rubik/stat/contracts/open-interest-history` with the selected 5m/15m period. The USD-denominated `oiUsd` field is used as `openInterestUsd`. Timestamp matching is exact against confirmed candle opens before the adapter normalizes to the engine's candle-close timestamp contract; this mapping still requires live-source verification.
- Contract taker flow is read from `/api/v5/rubik/stat/taker-volume-contract` with `unit=0` (crypto/base-currency units), mapping `sellVol` and `buyVol` into the engine's base-volume fields.
- Both statistics series are joined only by exact millisecond timestamp equality against confirmed candle opening timestamps. Unmatched rows, duplicates, and unconfirmed candle times are dropped; no nearest-neighbour matching is permitted. Taker flow retains candle-open timestamps; OI timestamps are normalized to candle-close (`timestampBasis=candle_close`) after the exact candle-open join, matching the watch monitor's close-time alignment contract. OKX's public documentation describes these statistics timestamps as Unix milliseconds but does not explicitly define open-vs-close semantics, so the OI normalization is provisional until a live sample confirms the boundary convention.
- OKX statistics endpoints have finite history windows and request limits. Missing/short history, rate limits, malformed rows, or unsupported instruments lower the result to `partial` / `unavailable`; they never fabricate evidence.
- Binance remains the default provider; the watch monitor has an explicit Binance/OKX selector and validates venue attribution.
- Official field mapping: [OKX API v5 documentation](https://www.okx.com/docs-v5/en/), Get contract open interest history and Get contract taker volume.


## 成本敏感性回放（新增）

- 历史候选先按逐根已收盘K线因果扫描并冻结；三个成本情景复用完全相同的候选ID、方向、信号时点和下一根开盘入场规则，不会因成本变化重新挑选信号。
- 默认情景（bps按每一侧计费，入场和出场分别扣除）：
  - 低成本：手续费 2 bps / side，滑点 1 bps / side。
  - 基准：手续费 5 bps / side，滑点 3 bps / side。
  - 压力：手续费 10 bps / side，滑点 8 bps / side。
- 这些只是研究压力假设，不代表任何交易所账户的实际费率、VIP等级、盘口点差或真实成交滑点。实际成本需按交易所、产品、账户等级和下单规模另行校准。
- 每个情景独立报告完整样本、胜率、平均净R、盈亏因子及分组结果；不能只展示低成本情景，也不能把不同币种拼成单条组合资金曲线。
- 成本情景只改变执行成本，不改变候选发现。样本不足、数据缺口、模糊出场仍按原规则排除，不会补足胜率分母。
- 极高成本可能把毛盈利交易转为净亏损；这属于压力测试结果，不代表预测实际亏损。



## 历史K线缺口隔离（新增）

- 历史候选扫描不再跨越缺失K线计算指标。发现时间间隔缺口后，短周期与由其派生的高周期上下文都会从缺口之后重新预热。
- 每段连续数据必须重新具备至少30根已收盘K线，才允许重新生成候选；缺口之前的数据不会与缺口之后的数据拼接成一个看似连续的指标窗口。
- 候选生成后的12根前瞻窗口仍单独要求时间连续；窗口缺口标记为 data-gap，不计入完成样本。
- 这项规则会减少缺口附近的候选数量，但优先保证数据完整性，不通过插值或补造K线恢复信号。


## OKX Rubik OI 时间戳边界（安全收紧）

- OKX 官方文档将合约 OI 历史响应的 `ts` 定义为 Unix 毫秒时间戳，但没有说明它对应统计周期K线的开盘边界还是收盘边界。合约 taker-volume 同样只描述 `ts` 为时间戳，没有给出明确的K线边界语义。
- 因此，当前实现只保留与 `confirm=1` K线开盘时间完全相等的 Rubik 行作为诊断候选；不再把 OI 时间戳加上周期秒数伪装成已确认的 `candle_close`。
- 这些 OI 样本标记为 `timestampBasis='unknown'`。能量引擎会拒绝未知时间语义，OI不参与评分；只要OI仍未被验证，OKX合约指标状态就不能仅凭这些样本升为 `ready`。
- 主动成交量仍采取严格时间戳相等匹配，不对邻近时间进行平移或插值。没有匹配的样本就丢弃。
- 当前联网文档查询不能替代真实接口响应样本。只有在本机/手机实际取得同一周期的 OKX K线、Rubik OI 和主动成交量响应，并核实边界后，才可以将 OI 标记改为已知语义。
