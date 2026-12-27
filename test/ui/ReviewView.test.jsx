import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ReviewView from '../../src/components/ReviewView.jsx'

afterEach(cleanup)

const questions = [
  {
    track: 'Beginner',
    question: {
      id: 'q1',
      q: 'Which clause filters rows?',
      options: ['ORDER BY', 'WHERE', 'GROUP BY'],
      answer: 1,
      explain: 'WHERE filters before grouping.',
    },
  },
  {
    track: 'Intermediate',
    question: {
      id: 'q2',
      q: 'Which join keeps unmatched left rows?',
      options: ['INNER JOIN', 'LEFT JOIN'],
      answer: 1,
      explain: 'LEFT JOIN keeps every left row.',
    },
  },
]

describe('ReviewView', () => {
  it('shows the caught-up empty state when there is nothing to review', () => {
    render(<ReviewView />)
    expect(screen.getByText(/Nothing to review/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Check answers/i })).not.toBeInTheDocument()
  })

  it('lists missed lessons and calls onPractice with the lesson id', () => {
    const onPractice = vi.fn()
    render(
      <ReviewView
        missedLessons={[
          { id: 'l-joins', title: 'Joining tables', track: 'Intermediate' },
          { id: 'l-select', title: 'SELECT basics' },
        ]}
        onPractice={onPractice}
      />,
    )

    expect(screen.getByText('Joining tables')).toBeInTheDocument()
    // a lesson without a track falls back to Beginner
    expect(screen.getByText('Beginner')).toBeInTheDocument()
    expect(screen.getByText('2 lessons · 0 questions to review')).toBeInTheDocument()

    const buttons = screen.getAllByRole('button', { name: 'Practice' })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0])
    expect(onPractice).toHaveBeenCalledWith('l-joins')
  })

  it('re-quizzes missed questions and scores the chosen answers', () => {
    render(<ReviewView missedQuestions={questions} />)

    expect(screen.getByText('0 lessons · 2 questions to review')).toBeInTheDocument()
    // explanations stay hidden until answers are checked
    expect(screen.queryByText('WHERE filters before grouping.')).not.toBeInTheDocument()

    // one right, one wrong
    fireEvent.click(screen.getByRole('radio', { name: 'WHERE' }))
    fireEvent.click(screen.getByRole('radio', { name: 'INNER JOIN' }))
    fireEvent.click(screen.getByRole('button', { name: /Check answers/i }))

    expect(screen.getByText('1 / 2 correct')).toBeInTheDocument()
    expect(screen.getByText('WHERE filters before grouping.')).toBeInTheDocument()
    screen.getAllByRole('radio').forEach((r) => expect(r).toBeDisabled())

    // Try again clears the score and re-opens the quiz
    fireEvent.click(screen.getByRole('button', { name: /Try again/i }))
    expect(screen.queryByText('1 / 2 correct')).not.toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'WHERE' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: /Check answers/i })).toBeInTheDocument()
  })

  it('scores a perfect run when every answer is right', () => {
    render(<ReviewView missedQuestions={questions} />)

    fireEvent.click(screen.getByRole('radio', { name: 'WHERE' }))
    fireEvent.click(screen.getByRole('radio', { name: 'LEFT JOIN' }))
    fireEvent.click(screen.getByRole('button', { name: /Check answers/i }))

    expect(screen.getByText('2 / 2 correct')).toBeInTheDocument()
  })

  it('scores unanswered questions as wrong', () => {
    render(<ReviewView missedQuestions={questions} />)
    fireEvent.click(screen.getByRole('button', { name: /Check answers/i }))
    expect(screen.getByText('0 / 2 correct')).toBeInTheDocument()
  })
})
