# 多币种自动监测与手机提醒

## 当前状态

此功能位于开发分支的草稿 PR 中，**尚未合并到 main，也尚未启用定时扫描或验证真实手机推送**。不要把本说明当作已经部署完成。

自动扫描采用 GitHub Actions，公开现货行情，不需要交易所 API Key，不读取 ChatGPT 登录态，也不会自动下单。

## 扫描规则

- 默认监测：BTCUSDT、ETHUSDT、SOLUSDT、BNBUSDT、XRPUSDT。
- 可通过仓库变量 `WATCH_SYMBOLS` 自定义，逗号分隔，最多 12 个现货交易对。
- 每 5 分钟启动一次扫描；分析 1 小时结构，并要求 4 小时方向一致。
- 只使用交易所明确标记为已收盘的 K 线；必须在收盘后 10 分钟内确认，否则不补发过期信号。
- 行情源不一致、行情延迟/过期、K 线缺口、结构不充分、目标价为估算值或风险收益几何关系无效时，均暂停提醒。
- 只有方向、结构、触发条件和高周期确认全部满足时才推送；否则不提醒。
- 推送包含确认收盘价、规则触发价、止损、两个结构目标和“至目标1”的风险收益比。
- 提醒是规则分析信息，不构成投资建议，不会自动下单，也不保证盈利。

## 启用步骤（需先由仓库维护者批准并合并 PR）

1. 在 Android 手机上安装 ntfy 应用。
2. 在 ntfy 中订阅一个足够随机、难以猜测的 topic。公共 ntfy 服务上的 topic 名称不是私密频道；知道名称的人可能订阅或向该 topic 发布消息，不要使用姓名、手机号等个人信息，也不要把 topic 名称公开。
3. 在 GitHub 仓库打开 **Settings → Secrets and variables → Actions → Secrets**，新增仓库 Secret：
   - Name：`NTFY_TOPIC`
   - Value：与手机订阅完全相同的 topic 名称。
4. 在 **Settings → Secrets and variables → Actions → Variables**，可选新增仓库 Variable：
   - Name：`WATCH_SYMBOLS`
   - Value 示例：`BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT`
   - 留空时使用上述默认五个币种；最多 12 个。
5. 经维护者批准将草稿 PR 合并到默认分支 `main` 后，进入 **Actions → Trend Workbench multi-coin monitor**。先在 **Run workflow** 中勾选 `test_push`，只发送一条明确标注为测试的手机通知，不会扫描市场；确认手机收到后，再取消勾选 `test_push` 手动运行一次真实行情扫描。随后 GitHub Actions 按工作流计划定时运行。GitHub 的定时任务可能延迟，不保证精确在每个五分钟整点启动。

## 去重与可靠性边界

工作流使用 GitHub Actions Cache 保存最近的已推送信号 ID，并限制同一监测工作流并发执行。推送成功后会立即写入本轮状态；如果状态文件损坏或写入失败，扫描会停止，避免在同一轮继续重复推送。

ntfy 推送和 GitHub 状态缓存不是同一个事务：极端情况下，ntfy 已收到消息但运行器在状态缓存保存前中断，后续运行仍可能重复提醒。因此系统尽量去重，但**不能承诺 exactly-once（绝对只推送一次）**。

## 尚未完成的上线验证

- 在默认分支启用工作流。
- 配置 `NTFY_TOPIC` 并在 Android ntfy 应用订阅。
- 手动触发工作流，确认真实行情扫描成功。
- 验证手机实际收到测试提醒，并确认没有触发自动交易。
