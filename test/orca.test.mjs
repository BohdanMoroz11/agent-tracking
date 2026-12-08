import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lastMessage } from '../orca.mjs';

const line = (over, message) => JSON.stringify({ type: 'assistant', ...over, message });
const text = t => [{ type: 'text', text: t }];

test('a transcript ends where the session itself last spoke', () => {
  assert.equal(lastMessage(''), null);
  assert.equal(lastMessage('{"type":"user"}\nnot json'), null);
  const working = [line({}, { stop_reason: 'end_turn', content: text('earlier') }), line({}, { stop_reason: 'tool_use', content: [...text('Reading.'), { type: 'tool_use' }] }), '{"type":"user"}'].join('\n');
  assert.deepEqual(lastMessage(working), { text: 'Reading.', error: false, closed: false });
  // A subagent's message is in the same file, and is not the session's.
  const done = [working, line({}, { stop_reason: 'end_turn', content: text('All done.\nRESULT: PR x') }), line({ isSidechain: true }, { stop_reason: 'end_turn', content: text('sub') }), ''].join('\n');
  assert.deepEqual(lastMessage(done), { text: 'All done.\nRESULT: PR x', error: false, closed: true });
  const limit = line({ isApiErrorMessage: true, error: 'rate_limit' }, { stop_reason: 'stop_sequence', content: text('You have hit your limit') });
  assert.deepEqual(lastMessage(limit), { text: 'You have hit your limit', error: true, closed: true });
});
