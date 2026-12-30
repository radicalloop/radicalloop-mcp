import { visible } from './visibility.ts'
import { z } from 'zod'
import services from '../data/services.json' with { type: 'json' }
import studies from '../data/case-studies.json' with { type: 'json' }
import pilot from '../data/pilot.json' with { type: 'json' }

const field = (max: number) => z.string().trim().min(1).max(max)
export const servicesSchema = z.strictObject({})
export const studiesSchema = z.strictObject({
  filter: field(100).optional().describe('Case-insensitive substring to match in the title, summary, tech stack or outcomes, e.g. "data". Omit to list all visible studies.')
})
export const costSchema = z.strictObject({
  projectType: z.enum(['ai_pilot', 'single_release', 'multi_workflow', 'unsure'])
    .describe('Project category, or "unsure" if undecided. This is context only and does not change the returned published pricing.'),
  scopeNotes: field(2000).describe('Describe the workflows and integrations, e.g. "Sync orders with our CRM". Omit personal data. These notes are context only and do not change the returned published pricing.'),
  timeline: field(120).describe('Preferred delivery window in plain text, e.g. "within 8 weeks". This is context only and does not change the returned published pricing or guarantee delivery.')
}).partial()
export const quoteSchema = z.strictObject({
  name: field(100).describe('Name of the person requesting the quote, e.g. "Alex Lee".'),
  email: field(254).pipe(z.email()).describe('Email address for replies to the quote request, e.g. "test@example.invalid".'),
  company: field(150).optional().describe('Name of the organization requesting the quote. Omit for an individual project.'),
  brief: field(4000).describe('Describe the project goals, required features and expected deliverables in plain text.'),
  budget: field(100).optional().describe('Approximate project budget as an amount or range with currency, e.g. "USD 10,000–15,000".'),
  timeline: field(120).optional().describe('Desired project start date, deadline or duration in plain text, e.g. "Launch by June 2027".')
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
