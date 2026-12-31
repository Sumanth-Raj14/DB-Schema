// Lesson tracks in teaching order, absolute beginner first. Foundations comes before
// the original Beginner track because it assumes literally no prior knowledge.
// 'Hands-on' holds the writable sandbox lessons (lesson.sandbox === true).
export const TRACK_ORDER = [
  'Foundations', 'Beginner', 'Querying', 'Intermediate',
  'Aggregation', 'Relationships', 'Advanced', 'Design', 'Operations', 'Hands-on',
];

// Anything missing or unknown counts as Beginner.
export const trackOf = (lesson) => (TRACK_ORDER.includes(lesson.track) ? lesson.track : 'Beginner');
