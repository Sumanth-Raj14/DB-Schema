import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import AchievementsPanel from '../../src/components/AchievementsPanel.jsx'

afterEach(cleanup)

// Two tracks, two lessons each — enough to gate a badge without a fixture file.
const lessons = [
  { id: 'b1', title: 'SELECT', track: 'Beginner' },
  { id: 'b2', title: 'WHERE', track: 'Beginner' },
  { id: 'i1', title: 'JOIN', track: 'Intermediate' },
  { id: 'i2', title: 'GROUP BY', track: 'Intermediate' },
]
const allIds = lessons.map((l) => l.id)
const allPassed = { Beginner: { passed: true }, Intermediate: { passed: true } }

const certButton = () => screen.getByRole('button', { name: /Certificate/i })
// The badge name sits next to its status/criterion line inside the same wrapper.
const badge = (name) => screen.getByText(name).parentElement

describe('AchievementsPanel', () => {
  it('counts completed lessons overall and per track', () => {
    render(<AchievementsPanel lessons={lessons} progress={['b1', 'b2', 'i1']} />)

    expect(screen.getByText(/\/ 4 lessons complete/)).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument() // completed count
    expect(screen.getByText('2/2')).toBeInTheDocument() // Beginner track
    expect(screen.getByText('1/2')).toBeInTheDocument() // Intermediate track
  })

  it('accepts progress as a Set, an array, or an object map', () => {
    const forms = [
      new Set(allIds),
      allIds,
      Object.fromEntries(allIds.map((id) => [id, true])),
      Object.fromEntries(allIds.map((id, i) => [i, id])),
    ]
    for (const progress of forms) {
      render(<AchievementsPanel lessons={lessons} progress={progress} />)
      expect(screen.getByText('4')).toBeInTheDocument()
      cleanup()
    }
  })

  it('locks a track badge until every lesson in that track is done', () => {
    render(<AchievementsPanel lessons={lessons} progress={['b1']} quizResults={allPassed} />)

    expect(badge('Beginner Master')).toHaveTextContent('Complete all 2 Beginner lessons (1/2)')
    expect(badge('Beginner Master')).not.toHaveTextContent('Earned')
  })

  it('keeps a track badge locked when its quiz was taken and failed', () => {
    render(
      <AchievementsPanel
        lessons={lessons}
        progress={allIds}
        quizResults={{ Beginner: { passed: false }, Intermediate: { passed: true } }}
      />,
    )

    expect(badge('Beginner Master')).toHaveTextContent('Pass the Beginner quiz')
    expect(badge('Intermediate Master')).toHaveTextContent('Earned')
  })

  it('earns a track badge when its lessons are done and its quiz passed', () => {
    render(<AchievementsPanel lessons={lessons} progress={allIds} quizResults={allPassed} />)

    expect(badge('Beginner Master')).toHaveTextContent('Earned')
    expect(badge('Beginner Master')).not.toHaveTextContent('quiz pending')
  })

  it('marks a finished track with no quiz result as earned but pending', () => {
    render(<AchievementsPanel lessons={lessons} progress={allIds} quizResults={{}} />)
    expect(badge('Beginner Master')).toHaveTextContent('Earned · quiz pending')
  })

  it('disables the Certificate button until every lesson is done AND every quiz passed', () => {
    // lessons incomplete
    render(<AchievementsPanel lessons={lessons} progress={['b1', 'b2', 'i1']} quizResults={allPassed} />)
    expect(certButton()).toBeDisabled()
    cleanup()

    // all lessons done, but a quiz never taken
    render(<AchievementsPanel lessons={lessons} progress={allIds} quizResults={{ Beginner: { passed: true } }} />)
    expect(certButton()).toBeDisabled()
    cleanup()

    // all lessons done, but a quiz failed
    render(
      <AchievementsPanel
        lessons={lessons}
        progress={allIds}
        quizResults={{ Beginner: { passed: true }, Intermediate: { passed: false } }}
      />,
    )
    expect(certButton()).toBeDisabled()
  })

  it('enables the Certificate button and opens the dialog once everything is complete', () => {
    render(<AchievementsPanel lessons={lessons} progress={allIds} quizResults={allPassed} />)

    const btn = certButton()
    expect(btn).toBeEnabled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    fireEvent.click(btn)
    const dialog = screen.getByRole('dialog', { name: /Certificate of Completion/i })
    expect(dialog).toHaveTextContent('SQL Mastery')
    expect(dialog).toHaveTextContent('all 4 lessons finished')

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('hides Export/Import when no handler is supplied', () => {
    render(<AchievementsPanel lessons={lessons} progress={[]} />)
    expect(screen.queryByRole('button', { name: /Export/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Import/i })).not.toBeInTheDocument()
  })
})

describe('AchievementsPanel with every track', () => {
  it('counts each track under its own name, not under Beginner', () => {
    const more = [...lessons, { id: 'f1', title: 'What a database is', track: 'Foundations' }, { id: 'o1', title: 'Transactions', track: 'Operations' }]
    render(<AchievementsPanel lessons={more} progress={['f1']} />)
    expect(screen.getByText('Foundations Master')).toBeInTheDocument()
    expect(screen.getByText('Operations Master')).toBeInTheDocument()
    expect(screen.getByText('1/1')).toBeInTheDocument() // Foundations
    expect(screen.getByText('0/1')).toBeInTheDocument() // Operations
    expect(screen.getAllByText('0/2')).toHaveLength(2) // Beginner and Intermediate keep their own two
  })
})
