import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLine, parseLog } from '../src/parse.js';

const GOOD = '{"ts":"t1","box":"tesla","type":"draft","tokens_in":10,"tokens_out":5,"ms":100,"ok":true}';

test('parseLine: valid line with model', () => {
  const line = '{"ts":"t2","box":"cloud","type":"review","model":"opus","tokens_in":50,"tokens_out":20,"ms":900,"ok":false}';
  assert.deepEqual(parseLine(line), {
    ts: 't2', box: 'cloud', type: 'review', model: 'opus',
    tokensIn: 50, tokensOut: 20, ms: 900, ok: false,
  });
});

test('parseLine: missing model defaults to "unknown"', () => {
  assert.equal(parseLine(GOOD).model, 'unknown');
});

test('parseLine: extra fields dropped, exactly 8 keys', () => {
  const rec = parseLine('{"ts":"t1","box":"b","type":"x","tokens_in":1,"tokens_out":2,"ms":3,"ok":true,"junk":9,"more":"y"}');
  assert.deepEqual(Object.keys(rec).sort(), ['box', 'ms', 'ok', 'tokensIn', 'tokensOut', 'ts', 'type'].concat(['model']).sort());
  assert.equal('junk' in rec, false);
});

test('parseLine: malformed JSON is null', () => {
  assert.equal(parseLine('not json at all'), null);
  assert.equal(parseLine('{"ts":'), null);
});

test('parseLine: non-object JSON is null', () => {
  assert.equal(parseLine('null'), null);
  assert.equal(parseLine('[1,2]'), null);
  assert.equal(parseLine('"str"'), null);
  assert.equal(parseLine('42'), null);
});

test('parseLine: missing required field is null', () => {
  assert.equal(parseLine('{"box":"b","type":"x","tokens_in":1,"tokens_out":2,"ms":3,"ok":true}'), null);
  assert.equal(parseLine('{"ts":"t","box":"b","type":"x","tokens_in":1,"tokens_out":2,"ms":3}'), null);
});

test('parseLine: empty-string required field is null', () => {
  assert.equal(parseLine('{"ts":"","box":"b","type":"x","tokens_in":1,"tokens_out":2,"ms":3,"ok":true}'), null);
  assert.equal(parseLine('{"ts":"t","box":"","type":"x","tokens_in":1,"tokens_out":2,"ms":3,"ok":true}'), null);
});

test('parseLine: bad numeric / boolean types are null', () => {
  assert.equal(parseLine('{"ts":"t","box":"b","type":"x","tokens_in":1.5,"tokens_out":2,"ms":3,"ok":true}'), null);
  assert.equal(parseLine('{"ts":"t","box":"b","type":"x","tokens_in":-1,"tokens_out":2,"ms":3,"ok":true}'), null);
  assert.equal(parseLine('{"ts":"t","box":"b","type":"x","tokens_in":"1","tokens_out":2,"ms":3,"ok":true}'), null);
  assert.equal(parseLine('{"ts":"t","box":"b","type":"x","tokens_in":1,"tokens_out":2,"ms":3,"ok":"true"}'), null);
});

test('parseLine: model present but not a non-empty string is null', () => {
  assert.equal(parseLine('{"ts":"t","box":"b","type":"x","model":"","tokens_in":1,"tokens_out":2,"ms":3,"ok":true}'), null);
  assert.equal(parseLine('{"ts":"t","box":"b","type":"x","model":7,"tokens_in":1,"tokens_out":2,"ms":3,"ok":true}'), null);
});

test('parseLog: blank lines ignored, bad lines skipped, order kept', () => {
  const text = '\n' + GOOD + '\n   \nBAD LINE\n' +
    '{"ts":"t9","box":"cloud","type":"gate","model":"opus","tokens_in":7,"tokens_out":8,"ms":9,"ok":true}\n\n';
  const out = parseLog(text);
  assert.equal(out.skipped, 1);
  assert.equal(out.records.length, 2);
  assert.equal(out.records[0].ts, 't1');
  assert.equal(out.records[1].ts, 't9');
});

test('parseLog: empty string', () => {
  assert.deepEqual(parseLog(''), { records: [], skipped: 0 });
});
