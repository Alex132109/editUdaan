import { useMemo } from 'react'
import { FileDiff } from 'lucide-react'

export default function DiffView({ diff, empty = 'No changes to show yet.' }: { diff: string; empty?: string }) {
  const lines = useMemo(() => diff.split('\n').slice(0, 4000), [diff])

  if (!diff.trim()) {
    return (
      <div className="diff-empty">
        <FileDiff size={18} />
        <span>{empty}</span>
      </div>
    )
  }

  return (
    <pre className="diff-view">
      {lines.map((line, index) => {
        let className = 'diff-line'
        if (line.startsWith('+') && !line.startsWith('+++')) className += ' add'
        else if (line.startsWith('-') && !line.startsWith('---')) className += ' del'
        else if (line.startsWith('@@')) className += ' hunk'
        else if (
          line.startsWith('diff ') ||
          line.startsWith('index ') ||
          line.startsWith('commit ') ||
          line.startsWith('Author:') ||
          line.startsWith('Date:')
        ) {
          className += ' meta'
        } else if (line.startsWith('---') || line.startsWith('+++')) {
          className += ' meta'
        }
        return (
          <span className={className} key={index}>
            {line || ' '}
            {'\n'}
          </span>
        )
      })}
    </pre>
  )
}
