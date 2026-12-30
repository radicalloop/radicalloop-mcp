import withheld from '../data/withheld.json' with { type: 'json' }

export function visible(path: string, excluded: readonly string[] = withheld) {
  return !excluded.includes(path.split('/').filter(Boolean).at(-1)!)
}
