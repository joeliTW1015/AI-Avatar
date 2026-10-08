import type { StudyGroup, StudyLayout } from '../../../shared/types'

/** A new reader: a folder starts with its file tree open, a single file with the file. */
export function initialLayout(single?: string): StudyLayout {
  return {
    groups: [{ tabs: single ? [single] : [], active: single ?? '' }],
    focus: 0,
    side: single ? null : 'files',
    open: []
  }
}

/** A saved layout made safe to use (at most two groups, none empty unless it is the only one). */
export function cleanLayout(l: StudyLayout | null, single?: string): StudyLayout {
  if (!l?.groups?.length) return initialLayout(single)
  let groups = l.groups
    .slice(0, 2)
    .map((g) => ({ ...g, tabs: [...new Set(g.tabs)] }))
    .map((g) => ({ ...g, active: g.tabs.includes(g.active) ? g.active : (g.tabs[0] ?? '') }))
  if (groups.length > 1) groups = groups.filter((g) => g.tabs.length)
  if (!groups.length) groups = [{ tabs: [], active: '' }]
  return {
    ...l,
    groups,
    focus: Math.min(Math.max(0, l.focus), groups.length - 1),
    open: l.open ?? []
  }
}

const withGroup = (l: StudyLayout, g: number, next: StudyGroup): StudyLayout => ({
  ...l,
  groups: l.groups.map((x, i) => (i === g ? next : x))
})

/** Drop empty groups when split (the other one takes the focus). */
function settle(l: StudyLayout): StudyLayout {
  if (l.groups.length < 2 || l.groups.every((g) => g.tabs.length)) return l
  const groups = l.groups.filter((g) => g.tabs.length)
  return { ...l, groups: groups.length ? groups : [{ tabs: [], active: '' }], focus: 0 }
}

/**
 * Open a file in a group (default: the focused one). A single click opens it as the preview tab,
 * which the next single click replaces; `pin` keeps it.
 */
export function openFile(l: StudyLayout, rel: string, pin: boolean, g = l.focus): StudyLayout {
  const grp = l.groups[g]
  if (grp.tabs.includes(rel))
    return {
      ...withGroup(l, g, {
        ...grp,
        active: rel,
        preview: pin && grp.preview === rel ? undefined : grp.preview
      }),
      focus: g
    }
  let tabs: string[]
  if (grp.preview && grp.tabs.includes(grp.preview))
    tabs = grp.tabs.map((t) => (t === grp.preview ? rel : t))
  else {
    const at = grp.tabs.indexOf(grp.active)
    tabs = [...grp.tabs.slice(0, at + 1), rel, ...grp.tabs.slice(at + 1)]
  }
  return { ...withGroup(l, g, { tabs, active: rel, preview: pin ? undefined : rel }), focus: g }
}

export function pinFile(l: StudyLayout, g: number, rel: string): StudyLayout {
  const grp = l.groups[g]
  return grp?.preview === rel ? withGroup(l, g, { ...grp, preview: undefined }) : l
}

export function closeFile(l: StudyLayout, g: number, rel: string): StudyLayout {
  const grp = l.groups[g]
  const at = grp.tabs.indexOf(rel)
  if (at < 0) return l
  const tabs = grp.tabs.filter((t) => t !== rel)
  const active = grp.active === rel ? (tabs[Math.min(at, tabs.length - 1)] ?? '') : grp.active
  return settle(
    withGroup(l, g, { tabs, active, preview: grp.preview === rel ? undefined : grp.preview })
  )
}

/** Split: the focused file opens on the right too. Unsplit: the right side's tabs join the left. */
export function toggleSplit(l: StudyLayout): StudyLayout {
  if (l.groups.length > 1) {
    const [a, b] = l.groups
    const tabs = [...a.tabs, ...b.tabs.filter((t) => !a.tabs.includes(t))]
    return { ...l, groups: [{ ...a, tabs, active: a.active || b.active }], focus: 0 }
  }
  const cur = l.groups[0].active
  if (!cur) return l
  return { ...l, groups: [l.groups[0], { tabs: [cur], active: cur }], focus: 1, split: l.split }
}

/** Move a tab to the other group (dragged there), or open a file there (dragged from the tree). */
export function moveFile(
  l: StudyLayout,
  from: number | null,
  rel: string,
  to: number
): StudyLayout {
  let next = l
  if (to >= next.groups.length)
    next = { ...next, groups: [...next.groups, { tabs: [], active: '' }] }
  if (from !== null && from !== to) {
    // Keep the target group in place when the source group empties and goes away.
    const grp = next.groups[from]
    const tabs = grp.tabs.filter((t) => t !== rel)
    next = withGroup(next, from, {
      tabs,
      active: grp.active === rel ? (tabs[0] ?? '') : grp.active,
      preview: grp.preview === rel ? undefined : grp.preview
    })
  }
  next = openFile(next, rel, true, to)
  return settle(next)
}

/** A file moved on disk: its tabs follow it. */
export function renameFile(l: StudyLayout, from: string, to: string): StudyLayout {
  const swap = (t: string): string => (t === from ? to : t)
  return {
    ...l,
    groups: l.groups.map((g) => ({
      tabs: [...new Set(g.tabs.map(swap))],
      active: swap(g.active),
      ...(g.preview ? { preview: swap(g.preview) } : {})
    }))
  }
}

/** Every file open in some tab */
export const openFiles = (l: StudyLayout): string[] => [...new Set(l.groups.flatMap((g) => g.tabs))]
