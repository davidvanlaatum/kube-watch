import {
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
} from '@mui/material'
import type { Column, SortState } from '../types'

type ResourceTableProps = {
  columns: Column[]
  items: any[]
  deletedKeys: ReadonlySet<string>
  selectedKey: string | null
  detailsOffset: number
  hasSelectedItem: boolean
  sort: SortState
  objectKey: (object: any) => string
  nextSort: (current: SortState, columnId: string) => SortState
  onSortChange: (updater: (sort: SortState) => SortState) => void
  onSelectKey: (updater: (key: string | null) => string | null) => void
  onSelectionChanged: () => void
}

export function ResourceTable({
  columns,
  items,
  deletedKeys,
  selectedKey,
  detailsOffset,
  hasSelectedItem,
  sort,
  objectKey,
  nextSort,
  onSortChange,
  onSelectKey,
  onSelectionChanged,
}: ResourceTableProps) {
  return (
    <TableContainer
      component={Paper}
      variant="outlined"
      className="resource-table"
      sx={{ maxHeight: hasSelectedItem ? `max(180px, calc(100vh - 190px - ${detailsOffset}px))` : 'calc(100vh - 190px)' }}
    >
      <Table size="small" stickyHeader>
        <TableHead>
          <TableRow>
            {columns.map(column => {
              const active = sort?.columnId === column.id
              return (
                <TableCell key={column.id} align={column.align} sortDirection={active ? sort.direction : false}>
                  <TableSortLabel
                    active={active}
                    direction={active ? sort.direction : 'asc'}
                    onClick={() => onSortChange(prev => nextSort(prev, column.id))}
                  >
                    {column.header}
                  </TableSortLabel>
                </TableCell>
              )
            })}
          </TableRow>
        </TableHead>
        <TableBody>
          {items.map((item: any) => {
            const key = objectKey(item)
            const deleted = deletedKeys.has(key)
            const deleting = Boolean(item.metadata?.deletionTimestamp)
            return (
              <TableRow
                key={key}
                selected={selectedKey === key}
                hover={!deleted}
                aria-disabled={deleted || undefined}
                title={deleted ? 'Resource removed; row will disappear shortly' : deleting ? 'Resource deletion in progress; details remain available' : undefined}
                sx={{
                  cursor: deleted ? 'default' : 'pointer',
                  ...(deleted || deleting ? { opacity: 0.6, '& td, & .name-cell > span': { textDecoration: 'line-through' } } : {}),
                }}
                onClick={() => {
                  if (deleted) return
                  onSelectKey(prev => {
                    const next = prev === key ? null : key
                    if (next !== prev) {
                      onSelectionChanged()
                    }
                    return next
                  })
                }}
              >
                {columns.map(column => <TableCell key={column.id} align={column.align} sx={column.id === 'name' ? { whiteSpace: 'nowrap' } : undefined}>{column.value(item)}</TableCell>)}
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
