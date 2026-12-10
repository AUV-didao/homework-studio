import assert from 'node:assert/strict';
import test from 'node:test';
import contract from '../homework-studio-直接上传/evidence-candidate.js';
import { requestCandidate } from '../src/evidence-candidate.mjs';

const input = {requestId:'a'.repeat(32),goalId:'relation',goal:'列等量关系',criterion:'总费用包含固定费用和按量收费',question:'固定费4元，每页2元，共20元，列式。',answer:'设 x 页。2x = 20。'};
const suggestion = {goalId:'relation',verdict:'gap',quote:'2x = 20',reason:'等式没有列入4元固定费。',unknown:null};
const reply = (content = JSON.stringify(suggestion),finish_reason='stop') => ({ok:true,json:async()=>({choices:[{finish_reason,message:{content}}]})});

test('provider receives only the authorized single-item payload; local request ID stays local', async () => {
  const result = await requestCandidate(input,{apiKey:'example',fetchImpl:async (url,options)=>{
    assert.equal(url,'https://api.deepseek.com/chat/completions');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.authorization,'Bearer example');
    const {requestId,...expected}=input;
    assert.deepEqual(JSON.parse(JSON.parse(options.body).messages[1].content),expected);
    return reply();
  }});
  assert.deepEqual(result,{requestId:input.requestId,suggestion});
  assert.equal(contract.parseResult(result,input),result.suggestion);
});

test('missing key and unexpected input fields fail before network', async () => {
  let count=0;
  const fetchImpl=async()=>{count++;};
  await assert.rejects(requestCandidate(input,{fetchImpl}),/未配置/);
  await assert.rejects(requestCandidate({...input,student:'demo'},{apiKey:'example',fetchImpl}),/材料格式/);
  assert.equal(count,0);
});

test('candidate must match the request and goal, with exact contiguous quote', () => {
  assert.throws(()=>contract.parseResult({requestId:'b'.repeat(32),suggestion},input),/不对应/);
  for(const patch of [{goalId:'balance'},{quote:'2x=20'},{quote:'4元'},{condition:'independent'},{quote:null}]) {
    assert.throws(()=>contract.parseSuggestion({...suggestion,...patch},input));
  }
  const insufficient={...suggestion,verdict:'insufficient',quote:null,unknown:'未见解释过程'};
  assert.equal(contract.parseSuggestion(insufficient,input),insufficient);
  assert.throws(()=>contract.parseSuggestion({...insufficient,unknown:null},input));
});

test('provider failures and malformed responses yield no candidate', async () => {
  for (const [fetchImpl,error] of [
    [async()=>{throw new Error('private upstream detail');},/未能连接/],
    [async()=>({ok:false,status:429}),/HTTP 429/],
    [async()=>reply('{'),/完整 JSON/],
    [async()=>reply('{}','length'),/完整 JSON/],
    [async()=>reply(JSON.stringify({...suggestion,quote:'x = 10'})),/逐字/],
  ]) await assert.rejects(requestCandidate(input,{apiKey:'example',fetchImpl}),error);
});
