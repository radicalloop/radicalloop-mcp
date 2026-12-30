import { visible } from './visibility.ts'
import { z } from 'zod'
import services from '../data/services.json' with { type: 'json' }
import studies from '../data/case-studies.json' with { type: 'json' }
import pilot from '../data/pilot.json' with { type: 'json' }

const field = (max: number) => z.string().trim().min(1).max(max)
export const servicesSchema = z.strictObject({})
export const studiesSchema = z.strictObject({ filter: field(100).optional() })
export const costSchema = z.strictObject({
  projectType: z.enum(['ai_pilot', 'single_release', 'multi_workflow', 'unsure']),
  scopeNotes: field(2000).describe('Brief project scope. Omit personal data.'),
  timeline: field(120).describe('Requested timing only, never a commitment.')
}).partial()
export const quoteSchema = z.strictObject({
  name: field(100), email: field(254).pipe(z.email()), company: field(150).optional(),
  brief: field(4000), budget: field(100).optional(), timeline: field(120).optional()
})
export const getServices = () => services
export function getCaseStudies(filter = '', excluded?: readonly string[]) {
  return studies.filter(item => visible(item.sourceUrl, excluded) && [item.title, item.summary, item.stack, ...item.outcomes]
    .join(' ').toLowerCase().includes(filter.toLowerCase()))
}

export function estimateCost() {
  const { build, ...sprint } = pilot
  return { pilot: sprint, builds: { terms: build, sourceUrl: pilot.sourceUrl } }
}

export const result = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }]
})
export const annotations = { readOnlyHint: true, openWorldHint: false }
