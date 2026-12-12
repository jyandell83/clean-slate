interface Props {
  page: number
  pageCount: number
  onPage: (page: number) => void
}

export function Pager({ page, pageCount, onPage }: Props) {
  if (pageCount <= 1) return null
  return (
    <div className="controls">
      <button disabled={page === 0} onClick={() => onPage(page - 1)}>
        ‹ Prev
      </button>
      <span>
        Page {page + 1} of {pageCount}
      </span>
      <button disabled={page >= pageCount - 1} onClick={() => onPage(page + 1)}>
        Next ›
      </button>
    </div>
  )
}
