import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { buildStudentDocx, createDraftGenerator } from '../src/classroom-drafts.mjs';

function readDocx(buffer) {
  assert(Buffer.isBuffer(buffer));
  const end = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(end), 0x06054b50);
  const count = buffer.readUInt16LE(end + 10), start = buffer.readUInt32LE(end + 16);
  const parts = new Map();
  let pos = start;
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(pos), 0x02014b50);
    const size = buffer.readUInt32LE(pos + 24), nameLength = buffer.readUInt16LE(pos + 28);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLength);
    const local = buffer.readUInt32LE(pos + 42);
    assert.equal(buffer.readUInt32LE(local), 0x04034b50);
    assert.equal(buffer.readUInt16LE(local + 8), 0);
    assert.equal(buffer.readUInt32LE(local + 22), size);
    assert.equal(buffer.toString('utf8', local + 30, local + 30 + nameLength), name);
    const body = buffer.subarray(local + 30 + nameLength, local + 30 + nameLength + size);
    assert.equal(buffer.readUInt32LE(local + 14), crc32(body));
    assert.equal(buffer.readUInt32LE(pos + 16), crc32(body));
    parts.set(name, body.toString());
    pos += 46 + nameLength;
  }
  assert.equal(pos, end);
  assert.equal(buffer.readUInt32LE(end + 12), end - start);
  return parts;
}

test('student DOCX is a valid three-part package with editable, escaped student text only', () => {
  const parts = readDocx(buildStudentDocx({title: '分层 <练习> & 复查', studentName: '私密姓名',
    items: [{prompt: '列方程\r\n再写\t式子', hint: '查看“总量”', original: '私密作答', answer: '私密答案'},
      {prompt: '第二题', teacherNote: '私密教师笔记'}, {prompt: '第三题', hint: ' '}] }));
  assert.deepEqual([...parts.keys()], ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
  assert.match(parts.get('[Content_Types].xml'), /wordprocessingml\.document\.main\+xml/);
  assert.match(parts.get('_rels/.rels'), /officeDocument" Target="word\/document\.xml"/);
  const doc = parts.get('word/document.xml');
  assert.deepEqual([...doc.matchAll(/<w:t xml:space="preserve">(.*?)<\/w:t>/g)].map(match => match[1]),
    ['分层 &lt;练习&gt; &amp; 复查', '1. 列方程', '再写', '式子', '提示：查看“总量”', '2. 第二题', '3. 第三题']);
  assert.match(doc, /<w:br\/>/);
  assert.match(doc, /<w:tab\/>/);
  assert.doesNotMatch([...parts.values()].join(''), /私密|documentProtection/);
});

test('student DOCX rejects invalid shape, XML characters and excessive sizes with status 400', () => {
  for (const bad of [null, {title: '', items: [{prompt: '题'}]}, {title: '题'.repeat(121), items: [{prompt: '题'}]},
    {title: '标题', items: []}, {title: '标题', items: Array(11).fill({prompt: '题'})}, {title: '标题', items: Array(1)},
    ...[null, {prompt: 1}, {prompt: '\u0000'}, {prompt: '题'.repeat(4001)}, {prompt: '题', hint: false}, {prompt: '题', hint: '字'.repeat(2001)}]
      .map(item => ({title: '标题', items: [item]}))]) {
    assert.throws(() => buildStudentDocx(bad), {status: 400});
  }
});

const criteria = '用方程表示总量';
const evidence = {prompt: '列方程表示费用', original: '  我写了 2x+8=26。 ', criteria};
const summary = {title: '总量练习', criteria, evidence: [{quote: '2x+8=26', observation: '写出等式。', condition: 'unknown', result: 'met'}]};
const item = {title: '总量练习', criteria, action: 'practice', summary: '已核对等式。'};
const key = 'fake-secret-key';
const evidenceDraft = {quote: '2x+8=26', observation: '引文包含总量等式。'};
const summaryDraft = {text: '证据显示写出等式；作答条件未知。'};
const itemDraft = {prompt: '列一个描述总费用的等式。', hint: '考虑固定部分。'};
const networkForbidden = () => { throw new Error('network must not be invoked'); };
const completion = (content, finish_reason = 'stop') => Response.json({choices: [{finish_reason,
  message: {content: typeof content === 'string' ? content : JSON.stringify(content)}}]});
const fromResponse = fn => createDraftGenerator({mode: 'deepseek', apiKey: key, fetchImpl: async () => fn()});
const safeError = status => error => error.status === status && /[\u4e00-\u9fff]/.test(error.message) && !error.message.includes(key) && !error.cause;

test('drafts default to off, missing key never calls fetch, and mock is deterministic and explicitly labeled', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; networkForbidden(); };
  await assert.rejects(createDraftGenerator()('evidence', evidence), safeError(503));
  for (const options of [{mode: 'off', apiKey: key}, {mode: 'deepseek'}, {mode: 'deepseek', apiKey: '  '}, {mode: 'other', apiKey: key}]) {
    await assert.rejects(createDraftGenerator({...options, fetchImpl})('evidence', evidence), safeError(503));
  }
  const generate = createDraftGenerator({mode: 'mock', fetchImpl});
  const draft = await generate('evidence', evidence);
  assert.deepEqual(draft, await generate('evidence', evidence));
  assert.equal(draft.mode, 'mock');
  assert.deepEqual(Object.keys(draft.draft), ['quote', 'observation']);
  assert(evidence.original.includes(draft.draft.quote));
  assert.match((await generate('summary', summary)).draft.text, /1 条证据/);
  assert.notEqual((await generate('item', item)).draft.hint, '');
  assert.equal((await generate('item', {...item, action: 'recheck'})).draft.hint, '');
  assert.equal(calls, 0);
});

test('DeepSeek receives only allowlisted context for all three kinds', async () => {
  for (const [kind, data, draft] of [['evidence', evidence, evidenceDraft], ['summary', summary, summaryDraft], ['item', item, itemDraft]]) {
    let calls = 0;
    const generate = createDraftGenerator({mode: 'deepseek', model: 'deepseek-test', apiKey: key, fetchImpl: async (url, request) => {
      calls++;
      assert.equal(url, 'https://api.deepseek.com/chat/completions');
      assert.equal(request.method, 'POST');
      assert.equal(request.redirect, 'error');
      assert.equal(request.headers.authorization, `Bearer ${key}`);
      assert(request.signal instanceof AbortSignal);
      const payload = JSON.parse(request.body);
      assert.equal(payload.model, 'deepseek-test');
      assert.deepEqual(payload.response_format, {type: 'json_object'});
      assert.deepEqual(payload.messages.map(x => x.role), ['system', 'user']);
      assert(!request.body.includes(key));
      assert.deepEqual(JSON.parse(payload.messages[1].content), data);
      return completion(draft);
    }});
    const privateData = {...data, studentId: 123, name: '私密姓名', answerId: 456};
    if (kind === 'summary') privateData.evidence = data.evidence.map(row => ({...row, id: 321, name: '私密姓名'}));
    assert.deepEqual(await generate(kind, privateData), {mode: 'deepseek', draft});
    assert.equal(calls, 1);
  }
});

test('按定稿分类：模型难度可以和出题配额不同，难题须有考法类别', async () => {
  const context = {...item, classify:true, difficulty:'easy'};
  const draft = {...itemDraft,prompt:'分别求两种租赁方案的费用，列方程找出两种方案费用相同的时长，并说明超过该时长时如何选择。',difficulty:'hard',family:'两种方案比较'};
  const generate=createDraftGenerator({mode:'deepseek',apiKey:key,fetchImpl:async (_,request)=>{
    const [system,user]=JSON.parse(request.body).messages;
    assert.match(system.content,/实际定稿.*不照抄出题配额/);
    assert.equal(JSON.parse(user.content).difficulty,'easy');
    return completion(draft);
  }});
  assert.deepEqual((await generate('item',context)).draft,draft);
  for (const invalid of [itemDraft,{...draft,difficulty:'unknown'},{...draft,family:'  '},{...draft,difficulty:'easy'}]) {
    await assert.rejects(fromResponse(()=>completion(invalid))('item',context),safeError(502));
  }
});

test('invalid contexts are rejected before requesting a model', async () => {
  let calls = 0;
  const generate = createDraftGenerator({mode: 'deepseek', apiKey: key, fetchImpl: () => { calls++; networkForbidden(); }});
  for (const [kind, data] of [['unsupported', {}], ['evidence', {...evidence, original: '  '}], ['evidence', {...evidence, original: '字'.repeat(2001)}],
    ['summary', {...summary, evidence: [null]}], ['summary', {...summary, evidence: Array(50).fill({...summary.evidence[0], quote: '字'.repeat(2000)})}],
    ['item', {...item, summary: {text: '不是字符串'}}]]) {
    await assert.rejects(generate(kind, data), safeError(400));
  }
  assert.equal(calls, 0);
});

test('DeepSeek rejects unsupported output keys and ungrounded or malformed drafts', async () => {
  const bad = [
    ['evidence', evidence, {...evidenceDraft, quote: '2x + 8 = 26'}],
    ['evidence', evidence, {...evidenceDraft, quote: ' '}],
    ['evidence', evidence, {...evidenceDraft, quote: evidence.prompt}],
    ['evidence', evidence, {...evidenceDraft, condition: 'independent'}],
    ['evidence', evidence, {...evidenceDraft, observation: `题面：${evidence.prompt}`}],
    ['summary', summary, {text: '字'.repeat(1501)}],
    ['summary', summary, {text: key}],
    ['item', item, {...itemDraft, answer: '不要公开'}],
    ['item', item, {prompt: '未提供 hint'}],
    ['item', {...item, action: 'recheck'}, itemDraft]
  ];
  for (const [kind, data, draft] of bad) await assert.rejects(fromResponse(() => completion(draft))(kind, data), safeError(502));
});

test('DeepSeek returns only safe errors for HTTP, transport, invalid JSON, incomplete and oversized responses', async () => {
  let cancelled = false;
  for (const response of [() => new Response(key, {status: 429}), () => { throw new Error(key); },
    () => new Response('not JSON'), () => completion('{broken'), () => completion(evidenceDraft, 'length'),
    () => new Response(new ReadableStream({start(controller) { controller.enqueue(new Uint8Array(32769)); }, cancel() { cancelled = true; }}))]) {
    await assert.rejects(fromResponse(response)('evidence', evidence), safeError(502));
  }
  assert(cancelled);
});

test('DeepSeek times out and aborts even if the controlled body does not resolve', async () => {
  let signal;
  const generate = createDraftGenerator({mode: 'deepseek', apiKey: key, timeoutMs: 10, fetchImpl: async (_, options) => {
    signal = options.signal;
    return new Response(new ReadableStream());
  }});
  await assert.rejects(generate('evidence', evidence), safeError(504));
  assert(signal.aborted);
});
