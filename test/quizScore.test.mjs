import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreQuiz } from '../src/learn/quizScore.js';

const quiz = {
  track: 'Beginner',
  title: 'Basics',
  questions: [
    { id: 'a', q: '1?', options: ['x', 'y'], answer: 1 },        // index answer
    { id: 'b', q: '2?', options: ['p', 'q'], answer: 'p' },      // literal answer
    { id: 'c', q: '3?', options: ['m', 'n'], answer: 0 },
  ],
};

test('scores correct/incorrect/unanswered and pass threshold', () => {
  const r = scoreQuiz(quiz, { a: 1, b: 1 /* wrong */ /* c unanswered */ });
  assert.equal(r.total, 3);
  assert.equal(r.correct, 1);
  assert.equal(r.percent, 33);
  assert.equal(r.passed, false);
  assert.equal(r.results.find((x) => x.id === 'a').isCorrect, true);
  assert.equal(r.results.find((x) => x.id === 'b').isCorrect, false); // literal-answer path
  assert.equal(r.results.find((x) => x.id === 'c').chosen, null);     // unanswered
});

test('all correct passes at default 70%', () => {
  const r = scoreQuiz(quiz, { a: 1, b: 0, c: 0 });
  assert.equal(r.percent, 100);
  assert.equal(r.passed, true);
});
