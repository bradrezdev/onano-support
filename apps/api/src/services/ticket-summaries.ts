/** One PostgREST read enriches the page of tickets already allowed by the
 * calling route. Explicit FK names prevent confusion with creator/closer
 * relationships to the same profiles table. */
export const TICKET_SUMMARY_SELECT =
  'id, contact_id, category_id, assigned_to, theme_id, flow_id, name, status, priority, due_at, is_major, created_at, updated_at, closed_at, deleted_at, ' +
  'category:categories!tickets_category_id_fkey(name), project:themes!tickets_theme_id_fkey(name), ' +
  'stage:flows!tickets_flow_id_fkey(name, theme_id), assignee:profiles!tickets_assigned_to_fkey(display_name)'

type Related<T> = T | T[] | null
type Named = { name: string }

export type TicketSummaryJoin = {
  id: string
  contact_id: string
  category_id: string
  assigned_to: string | null
  theme_id: string | null
  flow_id: string | null
  name: string
  status: 'open' | 'in_progress' | 'closed'
  priority: 'low' | 'normal' | 'high' | 'urgent'
  due_at: string | null
  is_major: boolean
  created_at: string
  updated_at: string
  closed_at: string | null
  deleted_at: string | null
  category: Related<Named>
  project: Related<Named>
  stage: Related<Named & { theme_id: string }>
  assignee: Related<{ display_name: string | null }>
}

export function unwrapRelated<T>(row: Related<T>): T | null {
  return Array.isArray(row) ? row[0] ?? null : row
}

export function buildTicketSummary({ category, project, stage, assignee, ...ticket }: TicketSummaryJoin) {
  const flow = unwrapRelated(stage)
  return {
    ...ticket,
    category_name: unwrapRelated(category)?.name ?? null,
    project_name: unwrapRelated(project)?.name ?? null,
    // The database FKs are independent. Older rows can refer to a process
    // from a different project; do not present it as that project's stage.
    stage_name: flow && flow.theme_id === ticket.theme_id ? flow.name : null,
    assigned_name: unwrapRelated(assignee)?.display_name ?? null,
  }
}
