import type { ReactNode } from 'react'

/** One titled part of an open task card. */
export function CardSection({
  title,
  icon,
  count,
  className,
  actions,
  children
}: {
  title: string
  icon?: ReactNode
  count?: number
  className?: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <section className={className ? `todo-card-section ${className}` : 'todo-card-section'}>
      <div className="todo-card-head">
        {icon}
        <h4>{title}</h4>
        {count !== undefined && (
          <span className="todo-card-count" data-testid="todo-card-count">
            {count}
          </span>
        )}
        <span className="grow" />
        {actions}
      </div>
      {children}
    </section>
  )
}
