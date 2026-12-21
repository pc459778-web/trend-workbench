import test from 'node:test';
import assert from 'node:assert/strict';
import { createDebateAdapters } from '../lib/multi-model-provider-adapter.ts';
import type { ModelAgent } from '../lib/ai/consensus.ts';
import type {
  ModelEvidence,
  IndependentModelReport,
  ModelChallenge,
  DebateHardGates,
} from '../lib/multi-model-debate.ts';

const evidence: ModelEvidence[] = Array.from({ length: 7 }, (_, i) => ({
  id: `e${i + 1}`,
  source: 'market-data',
  observedAt: 1000 + i,
  value: `证据内容 ${i + 1}`,
}));

const gates: DebateHardGates = {
  dataFresh: true,
  dataComplete: true,
  closedCandleTrigger: true,
  priceInsideEntryZone: true,
  higherTimeframesAligned: true,
  energyConfirmed: true,
  riskRewardAtLeastMinimum: true,
  noInvalidation: true, marketRegimeConfirmed: true,
};

function agent(role: ModelAgent['role'] = 'trend'): ModelAgent {
  return {
    id: `model-${role}`,
    role,
    endpoint: 'http://127.0.0.1:8088/v1/chat/completions',
    model: 'qwen2.5-1.5b-instruct',
    isLocal: true,
    estimatedCostUsdPerCall: 0,
  };
}

function report(modelId: string, providerId: string): IndependentModelReport {
  return {
    providerId,
    providerModelId: 'qwen2.5-1.5b-instruct',
    modelId,
    modelVersion: 'qwen2.5-1.5b-instruct',
    snapshotId: 'snapshot-1',
    role: 'trend',
    stage: 'independent',
    side: 'long',
    confidence: 0.8,
    thesis: '趋势向上',
    evidenceIds: ['e1'],
    risks: ['波动风险'],
  };
}

function mockFetch(
  handler: (body: Record<string, any>) => Response | Promise<Response>,
) {
  const original = globalThis.fetch;
  let calls = 0;
  let lastBody: Record<string, any> | undefined;

  globalThis.fetch = (async (_input: any, init?: RequestInit) => {
    calls++;
    lastBody = JSON.parse(String(init?.body));
    if (!lastBody) throw new Error('Mock request body is missing.');
    return handler(lastBody);
  }) as typeof fetch;

  return {
    get calls() { return calls; },
    get body() { return lastBody; },
    restore() { globalThis.fetch = original; },
  };
}

function ok(content: string, finish_reason: string | null = 'stop') {
  return new Response(JSON.stringify({
    choices: [{ message: { content }, finish_reason }],
  }), { status: 200 });
}

test('独立分析请求使用JSON模式和受限输出预算', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    side: 'long',
    confidence: 0.8,
    thesis: '趋势向上',
    evidenceIds: ['e1'],
    risks: ['波动风险'],
  })));

  try {
    const { providers } = createDebateAdapters([agent()]);
    const result = await providers[0].invoke(
      { stage: 'independent', snapshotId: 'snapshot-1', evidence },
      new AbortController().signal,
    );

    assert.equal(result.report.side, 'long');
    assert.equal(mock.calls, 1);
    assert.equal(mock.body?.max_tokens, 192);
    assert.deepEqual(mock.body?.response_format, { type: 'json_object' });
    assert.equal(mock.body?.messages?.length, 2);
    assert.match(mock.body?.messages?.[1]?.content, /e1/);
  } finally {
    mock.restore();
  }
});

test('独立报告拒绝字符串形式的证据ID，不自动转换数组', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    side: 'long',
    confidence: 0.8,
    thesis: '趋势向上',
    evidenceIds: 'e1',
    risks: ['波动风险'],
  })));

  try {
    const { providers } = createDebateAdapters([agent()]);
    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-1', evidence },
        new AbortController().signal,
      ),
      /字符串数组格式无效/,
    );
  } finally {
    mock.restore();
  }
});

test('0.5B独立分析直接拒绝未提供的证据ID', async () => {
  let attempts = 0;
  const mock = mockFetch(() => {
    attempts++;
    return ok(JSON.stringify({
      side: 'neutral',
      confidence: 0.6,
      thesis: attempts === 1 ? '简短理由' : '价格仍在区间内震荡，尚无明确突破',
      evidenceIds: ['e7'],
      risks: [],
    }));
  });

  try {
    const tiny = { ...agent('risk'), model: 'qwen2.5-0.5b-instruct' };
    const { providers } = createDebateAdapters([tiny]);

    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-tiny', evidence },
        new AbortController().signal,
      ),
      /未提供的证据ID/,
    );
    assert.equal(mock.calls, 1);
  } finally {
    mock.restore();
  }
});

test('交叉质疑使用独立的输出预算并保留真实证据ID', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    agrees: false,
    objection: '反向证据不足以支持原结论',
    counterEvidenceIds: ['e2'],
  })));

  try {
    const { providers } = createDebateAdapters([agent()]);
    const own = report('model-trend', 'http://127.0.0.1:8088');
    const target = report('model-risk', 'http://127.0.0.1:8089');

    const result = await providers[0].challenge(
      { snapshotId: 'snapshot-1', evidence, ownReport: own, targetReport: target },
      new AbortController().signal,
    );

    assert.equal(result.challenge.agrees, false);
    assert.deepEqual(result.challenge.counterEvidenceIds, ['e2']);
    assert.equal(mock.body?.max_tokens, 96);
    assert.match(mock.body?.messages?.[1]?.content, /model-risk/);
  } finally {
    mock.restore();
  }
});

test('中央裁决只收到压缩后的质疑字段', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    side: 'long',
    decision: 'waiting',
    rationale: '方向一致，但仍需等待入场条件',
    acceptedEvidenceIds: ['e1'],
    unresolvedConflicts: ['等待价格确认'],
  })));

  try {
    const { adjudicator } = createDebateAdapters([agent()]);
    const challenge: ModelChallenge = {
      providerId: 'http://127.0.0.1:8089',
      providerModelId: 'smollm2',
      modelId: 'model-risk',
      snapshotId: 'snapshot-1',
      targetModelId: 'model-trend',
      stage: 'challenge',
      agrees: false,
      objection: '反证理由',
      counterEvidenceIds: ['e2'],
    };

    const result = await adjudicator.invoke({
      snapshotId: 'snapshot-1',
      evidence,
      reports: [report('model-trend', 'http://127.0.0.1:8088')],
      challenges: [challenge],
      gates,
    }, new AbortController().signal);

    assert.equal(result.proposal.decision, 'waiting');
    assert.equal(mock.body?.max_tokens, 128);

    const prompt = mock.body?.messages?.[1]?.content as string;
    const parsed = prompt.match(/交叉质疑：(\[.*?\])\n本地硬门槛/s);
    assert.ok(parsed, '应找到中央裁决的质疑输入');

    const compact = JSON.parse(parsed[1]);
    assert.deepEqual(Object.keys(compact[0]).sort(), [
      'agrees',
      'counterEvidenceIds',
      'modelId',
      'objection',
      'targetModelId',
    ]);
    assert.equal(compact[0].modelId, 'model-risk');
  } finally {
    mock.restore();
  }
});

test('HTTP错误会保留有限长度的服务端错误信息', async () => {
  const mock = mockFetch(() => new Response('model endpoint unavailable', { status: 503 }));

  try {
    const { providers } = createDebateAdapters([agent()]);
    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-1', evidence },
        new AbortController().signal,
      ),
      /HTTP 503.*model endpoint unavailable/,
    );
  } finally {
    mock.restore();
  }
});

test('模型输出因token上限截断时必须作废', async () => {
  const mock = mockFetch(() => ok('{"side":"long"', 'length'));

  try {
    const { providers } = createDebateAdapters([agent()]);
    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-1', evidence },
        new AbortController().signal,
      ),
      /输出达到token上限/,
    );
  } finally {
    mock.restore();
  }
});

test('输入超过上下文预算时不发送HTTP请求', async () => {
  const mock = mockFetch(() => ok('{}'));

  try {
    const { providers } = createDebateAdapters([agent()]);
    await assert.rejects(
      providers[0].invoke({
        stage: 'independent',
        snapshotId: 'x'.repeat(6000),
        evidence,
      }, new AbortController().signal),
      /超过安全上下文预算/,
    );
    assert.equal(mock.calls, 0);
  } finally {
    mock.restore();
  }
});

test('拒绝非JSON响应', async () => {
  const mock = mockFetch(() => ok('模型暂时无法判断'));

  try {
    const { providers } = createDebateAdapters([agent()]);
    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-1', evidence },
        new AbortController().signal,
      ),
      /JSON/,
    );
  } finally {
    mock.restore();
  }
});

test('证据筛选优先覆盖后置的能量、高周期、结构和候选证据', async () => {
  const prioritized: ModelEvidence[] = [
    { id: 'e1', source: 'market-data', observedAt: 1, value: '普通行情记录一' },
    { id: 'e2', source: 'indicator', observedAt: 2, value: '普通指标记录二' },
    { id: 'e3', source: 'derivatives', observedAt: 3, value: '能量总览：方向向上，覆盖率80%' },
    { id: 'e4', source: 'indicator', observedAt: 4, value: '高周期趋势：4h EMA方向向上' },
    { id: 'e5', source: 'structure', observedAt: 5, value: '支撑位与压力位结构' },
    { id: 'e6', source: 'indicator', observedAt: 6, value: '策略候选：ID=candidate-1' },
    { id: 'e7', source: 'market-data', observedAt: 7, value: '最新已收盘K线价格变化' },
  ];

  const mock = mockFetch(() => ok(JSON.stringify({
    side: 'long',
    confidence: 0.8,
    thesis: '多类证据方向一致',
    evidenceIds: ['e3', 'e4', 'e5', 'e6', 'e7'],
    risks: ['仍需等待入场确认'],
  })));

  try {
    const { providers } = createDebateAdapters([agent()]);
    await providers[0].invoke({
      stage: 'independent',
      snapshotId: 'snapshot-priority',
      evidence: prioritized,
    }, new AbortController().signal);

    const prompt = mock.body?.messages?.[1]?.content as string;
    const match = prompt.match(/证据：(\[.*?\])\n输出格式/s);
    assert.ok(match, '应找到发送给模型的证据列表');

    const sent = JSON.parse(match[1]) as Array<{ id: string }>;
    assert.deepEqual(sent.map(item => item.id), ['e3', 'e4', 'e5', 'e6', 'e7']);
  } finally {
    mock.restore();
  }
});


test('独立分析方向允许英文大小写和首尾空格规范化', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    side: ' LONG ',
    confidence: 0.8,
    thesis: '趋势向上',
    evidenceIds: ['e1'],
    risks: ['波动风险'],
  })));

  try {
    const { providers } = createDebateAdapters([agent()]);
    const result = await providers[0].invoke(
      { stage: 'independent', snapshotId: 'snapshot-1', evidence },
      new AbortController().signal,
    );
    assert.equal(result.report.side, 'long');
  } finally {
    mock.restore();
  }
});

test('独立分析拒绝中文或未知方向并显示原始值', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    side: '看涨',
    confidence: 0.8,
    thesis: '趋势向上',
    evidenceIds: ['e1'],
    risks: ['波动风险'],
  })));

  try {
    const { providers } = createDebateAdapters([agent()]);
    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-1', evidence },
        new AbortController().signal,
      ),
      /独立报告方向无效：".*看涨/,
    );
  } finally {
    mock.restore();
  }
});

test('0.5B独立分析缺字段时纠错一次并成功', async () => {
  let count = 0;
  const mock = mockFetch(() => {
    count++;
    if (count === 1) {
      return ok(JSON.stringify({
        side: 'neutral',
        confidence: 0.5,
        thesis: '等待趋势确认',
      }));
    }
    return ok(JSON.stringify({
      side: 'neutral',
      confidence: 0.5,
      thesis: '等待趋势确认',
      evidenceIds: ['e1'],
      risks: [],
    }));
  });
  try {
    const tiny = { ...agent('risk'), model: 'qwen2.5-0.5b-instruct' };
    const { providers } = createDebateAdapters([tiny]);
    const result = await providers[0].invoke(
      { stage: 'independent', snapshotId: 'snapshot-tiny', evidence },
      new AbortController().signal,
    );
    assert.equal(result.report.side, 'neutral');
    assert.deepEqual(result.report.evidenceIds, ['e1']);
    assert.deepEqual(result.report.risks, []);
    assert.equal(mock.calls, 2);
    assert.equal(mock.body?.max_tokens, 256);
    assert.match(String(mock.body?.messages?.[1]?.content), /上次输出/);
  } finally {
    mock.restore();
  }
});


test('0.5B缺字段纠错后论点无效时继续语义纠错', async () => {
  let count = 0;
  const mock = mockFetch(() => {
    count++;

    if (count === 1) {
      return ok(JSON.stringify({
        side: 'neutral',
        confidence: 0.5,
        thesis: '初次输出缺少必需字段',
      }));
    }

    if (count === 2) {
      return ok(JSON.stringify({
        side: 'neutral',
        confidence: 0.5,
        thesis: '简短理由',
        evidenceIds: ['e1'],
        risks: [],
      }));
    }

    return ok(JSON.stringify({
      side: 'neutral',
      confidence: 0.6,
      thesis: '价格跌破短期支撑，且成交量同步放大',
      evidenceIds: ['e1'],
      risks: [],
    }));
  });

  try {
    const tiny = { ...agent('risk'), model: 'qwen2.5-0.5b-instruct' };
    const { providers } = createDebateAdapters([tiny]);

    const result = await providers[0].invoke(
      { stage: 'independent', snapshotId: 'snapshot-tiny-three-stage', evidence },
      new AbortController().signal,
    );

    assert.equal(result.report.side, 'neutral');
    assert.equal(result.report.thesis, '价格跌破短期支撑，且成交量同步放大');
    assert.deepEqual(result.report.evidenceIds, ['e1']);
    assert.deepEqual(result.report.risks, []);
    assert.equal(mock.calls, 3);
  } finally {
    mock.restore();
  }
});


test('0.5B语义纠错后仍必须通过证据字段完整校验', async (t) => {
  const cases = [
    {
      name: '缺少 evidenceIds',
      output: {
        side: 'neutral',
        confidence: 0.6,
        thesis: '价格跌破短期支撑，成交量同步放大',
        risks: [],
      },
      error: /字符串数组格式无效/,
    },
    {
      name: 'evidenceIds 不是字符串数组',
      output: {
        side: 'neutral',
        confidence: 0.6,
        thesis: '价格跌破短期支撑，成交量同步放大',
        evidenceIds: 'e1',
        risks: [],
      },
      error: /字符串数组格式无效/,
    },
    {
      name: '引用未提供的证据ID',
      output: {
        side: 'neutral',
        confidence: 0.6,
        thesis: '价格跌破短期支撑，成交量同步放大',
        evidenceIds: ['e7'],
        risks: [],
      },
      error: /未提供的证据ID/,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async () => {
      let attempts = 0;
      const mock = mockFetch(() => {
        attempts++;

        if (attempts === 1) {
          return ok(JSON.stringify({
            side: 'neutral',
            confidence: 0.5,
            thesis: '初次输出缺少必需字段',
          }));
        }

        if (attempts === 2) {
          return ok(JSON.stringify({
            side: 'neutral',
            confidence: 0.5,
            thesis: '简短理由',
            evidenceIds: ['e1'],
            risks: [],
          }));
        }

        return ok(JSON.stringify(scenario.output));
      });

      try {
        const tiny = {
          ...agent('risk'),
          model: 'qwen2.5-0.5b-instruct',
        };
        const { providers } = createDebateAdapters([tiny]);

        await assert.rejects(
          providers[0].invoke(
            {
              stage: 'independent',
              snapshotId: 'snapshot-tiny-semantic-validation',
              evidence,
            },
            new AbortController().signal,
          ),
          scenario.error,
        );

        assert.equal(mock.calls, 3);
      } finally {
        mock.restore();
      }
    });
  }
});

test('SmolLM2独立分析截断后使用精简提示词重试', async () => {
  let attempts = 0;
  const mock = mockFetch(() => {
    attempts++;
    if (attempts === 1) return ok('{}', 'length');
    return ok(JSON.stringify({
      side: 'neutral',
      confidence: 0.6,
      thesis: '短周期价格盘整，暂未形成明确方向',
      evidenceIds: ['e1'],
      risks: [],
    }));
  });

  try {
    const smollm = {
      ...agent('challenger'),
      id: 'smollm-local',
      endpoint: 'http://127.0.0.1:8089/v1/chat/completions',
      model: '/models/SmolLM2-360M-Instruct-Q4_K_M.gguf',
    };
    const { providers } = createDebateAdapters([smollm]);
    const result = await providers[0].invoke(
      { stage: 'independent', snapshotId: 'snapshot-smollm', evidence },
      new AbortController().signal,
    );

    assert.equal(result.report.side, 'neutral');
    assert.deepEqual(result.report.evidenceIds, ['e1']);
    assert.equal(mock.calls, 2);
    assert.equal(mock.body?.max_tokens, 384);

    const prompt = String(mock.body?.messages?.[1]?.content ?? '');
    assert.match(prompt, /职责:/);
    assert.match(prompt, /e1/);
    assert.doesNotMatch(prompt, /"source"|"observedAt"/);
  } finally {
    mock.restore();
  }
});

test('0.5B独立分析拒绝格式错误提示伪装成论点', async () => {
  let count = 0;
  const mock = mockFetch(() => {
    count++;
    if (count === 1) {
      return ok(JSON.stringify({
        side: 'long',
        confidence: 0.9,
        thesis: '价格短线偏强',
        evidenceIds: ['e1'],
        risks: 0,
      }));
    }
    return ok(JSON.stringify({
      side: 'long',
      confidence: 0.9,
      thesis: '模型返回的字符串数组格式无效：字段=risks；不是JSON数组，实际类型=number。',
      evidenceIds: ['e1'],
      risks: [],
    }));
  });

  try {
    const tiny = { ...agent('risk'), model: 'qwen2.5-0.5b-instruct' };
    const { providers } = createDebateAdapters([tiny]);

    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-tiny', evidence },
        new AbortController().signal,
      ),
      /包含模型诊断信息/,
    );
    assert.equal(mock.calls, 3);
  } finally {
    mock.restore();
  }
});

test('0.5B独立分析纠错后仍缺字段必须失败', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    side: 'neutral',
    confidence: 0.5,
    thesis: '等待趋势确认',
  })));
  try {
    const tiny = { ...agent('risk'), model: 'qwen2.5-0.5b-instruct' };
    const { providers } = createDebateAdapters([tiny]);
    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-tiny', evidence },
        new AbortController().signal,
      ),
      /字符串数组格式无效/,
    );
    assert.equal(mock.calls, 2);
  } finally {
    mock.restore();
  }
});

test('0.5B独立分析格式纠错后仍拒绝字符串证据ID', async () => {
  const mock = mockFetch(() => ok(JSON.stringify({
    side: 'neutral',
    confidence: 0.5,
    thesis: '等待趋势确认',
    evidenceIds: 'e1',
    risks: [],
  })));
  try {
    const tiny = { ...agent('risk'), model: 'qwen2.5-0.5b-instruct' };
    const { providers } = createDebateAdapters([tiny]);
    await assert.rejects(
      providers[0].invoke(
        { stage: 'independent', snapshotId: 'snapshot-tiny', evidence },
        new AbortController().signal,
      ),
      /字符串数组格式无效/,
    );
    assert.equal(mock.calls, 2);
  } finally {
    mock.restore();
  }
});


test('0.5B交叉质疑只使用精简证据并保留真实证据ID', async () => {
  const mock = mockFetch(body => {
    const content = String(body.messages?.[1]?.content ?? '');
    const ids = [...content.matchAll(/"id":"(e\d+)","value":/g)].map(match => match[1]);
    return ok(JSON.stringify({
      agrees: false,
      objection: '目标论点缺少足够的反向证据支持',
      counterEvidenceIds: [ids[0] ?? 'e1'],
    }));
  });

  try {
    const tinyAgent: ModelAgent = {
      ...agent(),
      model: 'qwen2.5-0.5b-instruct',
    };
    const { providers } = createDebateAdapters([tinyAgent]);
    const own = report('model-trend', 'http://127.0.0.1:8088');
    const target = report('model-risk', 'http://127.0.0.1:8089');

    const result = await providers[0].challenge(
      { snapshotId: 'snapshot-1', evidence, ownReport: own, targetReport: target },
      new AbortController().signal,
    );

    const content = String(mock.body?.messages?.[1]?.content ?? '');
    const ids = [...content.matchAll(/"id":"(e\d+)","value":/g)].map(match => match[1]);

    assert.equal(mock.body?.max_tokens, 96);
    assert.match(content, /model-risk/);
    assert.ok(ids.length > 0 && ids.length <= 2);
    assert.doesNotMatch(content, /"source"|"observedAt"/);
    assert.deepEqual(result.challenge.counterEvidenceIds, [ids[0]]);
  } finally {
    mock.restore();
  }
});
