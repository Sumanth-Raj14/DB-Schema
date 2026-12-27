import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getMissedLessons, getMissedQuestions } from '../src/learn/reviewQueue.js';

const lessons = [
  { id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' },
];

test('getMissedLessons accepts a Set or an array, in lessons order', () => {
  assert.deepEqual(getMissedLessons(lessons, new Set(['c', 'a'])).map((l) => l.id), ['a', 'c']);
  assert.deepEqual(getMissedLessons(lessons, ['b']).map((l) => l.id), ['b']);
  assert.deepEqual(getMissedLessons(lessons, []), []);
});

const quizzes = [
  { track: 'Beginner', questions: [{ id: 'q1', q: 'Q1', options: ['x', 'y'], answer: 0 }, { id: 'q2', q: 'Q2', options: ['x', 'y'], answer: 1 }] },
];
const quizResults = {
  Beginner: { percent: 50, perQuestion: [{ id: 'q1', correct: true }, { id: 'q2', correct: false }] },
};

test('getMissedQuestions returns only wrong questions resolved to full objects', () => {
  const missed = getMissedQuestions(quizzes, quizResults);
  assert.equal(missed.length, 1);
  assert.equal(missed[0].track, 'Beginner');
  assert.equal(missed[0].question.id, 'q2');
  assert.deepEqual(missed[0].question.options, ['x', 'y']);
});

test('tolerates missing / partial / unknown data without throwing', () => {
  assert.deepEqual(getMissedQuestions(quizzes, {}), []);
  assert.deepEqual(getMissedQuestions(quizzes, { Beginner: {} }), []); // no perQuestion
  assert.deepEqual(getMissedQuestions(quizzes, { Beginner: { perQuestion: [{ id: 'nope', correct: false }] } }), []); // unknown id
  assert.deepEqual(getMissedQuestions(null, null), []);
  assert.deepEqual(getMissedLessons(null, null), []);
});
