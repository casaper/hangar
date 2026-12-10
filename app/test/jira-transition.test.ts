import assert from 'node:assert/strict';
import { test } from 'node:test';

import { transitionTo } from '../src/jira-transition.ts';

const transitions = {
  transitions: [
    { id: '11', name: 'Start review', to: { name: 'In Review' } },
    { id: '21', name: 'Done', to: { name: 'Done' } },
  ],
};

test('transitionTo finds the transition by the status it ends in', () => {
  assert.deepEqual(transitionTo(transitions, 'in review'), { id: '11' });
});

test('transitionTo falls back to the transition name, and answers nothing for a stranger', () => {
  assert.deepEqual(transitionTo(transitions, 'Done'), { id: '21' });
  assert.equal(transitionTo(transitions, 'Blocked'), undefined);
  assert.equal(transitionTo(undefined, 'Done'), undefined);
});
