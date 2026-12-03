import { useState } from 'react'
import { errorMessage } from '../../api/client'
import { useApi } from '../../api/context'
import type { IndexRow, Side } from '../../api/types'
import { Button, Select, TextInput } from '../../components/ui/primitives'
import connectionStyles from '../../components/Connection.module.css'
import styles from './Migration.module.css'

interface Props {
  /** The side indices are copied from; previews count documents there. */
  side: Side
  /** Selected indices, in the copy source's order. */
  selectedRows: IndexRow[]
  query: string
  onQueryChange: (query: string) => void
}

/** The Lucene query applied to a migration, with a document-count preview on
 * one selected index. */
export function QueryPreview({ side, selectedRows, query, onQueryChange }: Props) {
  const api = useApi()
  const [preview, setPreview] = useState({ index: '', result: '', busy: false })
  // A deselected index is no longer offered.
  const previewIndex = selectedRows.some((row) => row.name === preview.index) ? preview.index : ''

  const runPreview = async () => {
    if (!previewIndex) {
      setPreview((prev) => ({ ...prev, result: 'Select an index first' }))
      return
    }
    setPreview({ index: previewIndex, result: 'querying…', busy: true })
    try {
      const result = await api.previewQuery(side, previewIndex, query || '*')
      setPreview({ index: previewIndex, result: `${result.count.toLocaleString()} docs match`, busy: false })
    } catch (error) {
      setPreview({ index: previewIndex, result: `Error: ${errorMessage(error)}`, busy: false })
    }
  }

  return (
    <form
      className={`${connectionStyles.row} ${styles.queryRow}`}
      aria-label="Document query"
      onSubmit={(event) => {
        event.preventDefault()
        void runPreview()
      }}
    >
      <span className={styles.queryLabel}>Query</span>
      <TextInput
        type="search"
        aria-label="Lucene query"
        placeholder="Lucene query (empty = all docs)"
        value={query}
        onChange={(event) => { onQueryChange(event.target.value) }}
      />
      <Select
        className={styles.previewSelect}
        aria-label="Preview index"
        value={previewIndex}
        onChange={(event) => { setPreview((prev) => ({ ...prev, index: event.target.value })) }}
      >
        <option value="">-- pick index --</option>
        {selectedRows.map((index) => (
          <option key={index.name} value={index.name}>
            {index.name}
          </option>
        ))}
      </Select>
      <Button type="submit" small disabled={preview.busy}>
        Preview
      </Button>
      <span className={styles.previewResult} aria-live="polite">
        {preview.result}
      </span>
    </form>
  )
}
