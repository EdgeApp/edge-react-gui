import { type CouchClient, type CouchDoc, CouchError } from '../stack/couch'

/**
 * An in-memory CouchDB with the semantics the control server relies on:
 * leaf revisions (deleted ones included), purge, `new_edits: false`
 * inserts, conflicting puts, and a small Mango matcher.
 */
export interface FakeCouch extends CouchClient {
  /** Database → document id → leaf revisions. */
  readonly dbs: Map<string, Map<string, CouchDoc[]>>
  /** Every revision ever purged, as `db/id@rev`. */
  readonly purged: string[]
  /** Every view brought up to date, as `db/design/view`, then any `/partition`. */
  readonly updated: string[]
  /** Seeds a document at an exact revision. */
  seed: (db: string, doc: CouchDoc) => void
  winner: (db: string, id: string) => CouchDoc | undefined
}

/** The order Mango compares strings in, where `;` comes before `:`. */
const icu = new Intl.Collator('en')

function revNumber(rev: string | undefined): number {
  return Number((rev ?? '0-').split('-')[0])
}

function matchValue(value: unknown, condition: unknown): boolean {
  if (condition != null && typeof condition === 'object') {
    const ops = condition as Record<string, unknown>
    return Object.entries(ops).every(([op, arg]) => {
      if (op === '$in') return (arg as unknown[]).includes(value)
      if (op === '$gt' || op === '$lt') {
        if (typeof value !== 'string') return false
        const order = icu.compare(value, String(arg))
        return op === '$gt' ? order > 0 : order < 0
      }
      if (op === '$eq') return value === arg
      if (op === '$elemMatch') {
        return Array.isArray(value) && value.some(item => matchValue(item, arg))
      }
      throw new Error(`fake couch: no ${op}`)
    })
  }
  return value === condition
}

export function matchSelector(doc: CouchDoc, selector: object): boolean {
  return Object.entries(selector).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as object[]).some(s => matchSelector(doc, s))
    }
    if (key === '$and') {
      return (condition as object[]).every(s => matchSelector(doc, s))
    }
    // A dotted key reaches into nested fields, as Mango's does:
    const value = key
      .split('.')
      .reduce<unknown>(
        (at, part) =>
          at != null && typeof at === 'object'
            ? (at as Record<string, unknown>)[part]
            : undefined,
        doc
      )
    return matchValue(value, condition)
  })
}

export function makeFakeCouch(): FakeCouch {
  const dbs = new Map<string, Map<string, CouchDoc[]>>()
  const purged: string[] = []
  const updated: string[] = []
  let counter = 0

  function table(db: string): Map<string, CouchDoc[]> {
    let out = dbs.get(db)
    if (out == null) {
      out = new Map()
      dbs.set(db, out)
    }
    return out
  }

  function winner(db: string, id: string): CouchDoc | undefined {
    const leaves = (table(db).get(id) ?? []).filter(
      doc => doc._deleted !== true
    )
    leaves.sort((a, b) => revNumber(b._rev) - revNumber(a._rev))
    return leaves[0]
  }

  function addLeaf(db: string, doc: CouchDoc): void {
    const leaves = table(db).get(doc._id) ?? []
    if (!leaves.some(leaf => leaf._rev === doc._rev)) leaves.push({ ...doc })
    table(db).set(doc._id, leaves)
  }

  async function remove(db: string, id: string, rev: string): Promise<void> {
    const current = winner(db, id)
    if (current?._rev !== rev) {
      throw new CouchError(409, `fake couch: conflict on ${db}/${id}`)
    }
    table(db).set(id, [
      {
        _id: id,
        _rev: `${revNumber(rev) + 1}-fake${++counter}`,
        _deleted: true
      }
    ])
  }

  return {
    dbs,
    purged,
    updated,
    winner,
    seed: addLeaf,

    async leafRevs(db, id) {
      return (table(db).get(id) ?? []).map(doc => String(doc._rev))
    },

    async purge(db, revs) {
      // CouchDB's defaults refuse a bigger purge outright:
      const ids = Object.keys(revs).length
      const count = Object.values(revs).flat().length
      if (ids > 100 || count > 1000) {
        throw new CouchError(
          400,
          `fake couch: purge of ${ids} ids, ${count} revisions`
        )
      }
      for (const [id, list] of Object.entries(revs)) {
        const left = (table(db).get(id) ?? []).filter(
          doc => !list.includes(String(doc._rev))
        )
        for (const rev of list) purged.push(`${db}/${id}@${rev}`)
        if (left.length === 0) table(db).delete(id)
        else table(db).set(id, left)
      }
    },

    async insertExact(db, docs) {
      for (const doc of docs) addLeaf(db, doc)
    },

    async find(db, selector, fields) {
      const out: CouchDoc[] = []
      for (const id of [...table(db).keys()].sort()) {
        const doc = winner(db, id)
        if (doc == null || !matchSelector(doc, selector)) continue
        if (fields == null) {
          out.push({ ...doc })
        } else {
          const picked: CouchDoc = { _id: doc._id }
          for (const field of fields) picked[field] = doc[field]
          out.push(picked)
        }
      }
      return out
    },

    async get(db, id) {
      const doc = winner(db, id)
      return doc == null ? undefined : { ...doc }
    },

    async put(db, doc) {
      const current = winner(db, doc._id)
      if (current?._rev !== doc._rev) {
        throw new CouchError(409, `fake couch: conflict on ${db}/${doc._id}`)
      }
      const rev = `${revNumber(current?._rev) + 1}-fake${++counter}`
      table(db).set(doc._id, [{ ...doc, _rev: rev }])
    },

    remove,

    async removePartition(db, partition) {
      let removed = 0
      for (const id of table(db).keys()) {
        const doc = winner(db, id)
        if (doc == null || !id.startsWith(`${partition}:`)) continue
        await remove(db, id, String(doc._rev))
        removed += 1
      }
      return removed
    },

    async databases() {
      return [...dbs.keys()].sort()
    },

    async updateView(db, design, view, partition) {
      const at = partition == null ? '' : `/${partition}`
      updated.push(`${db}/${design}/${view}${at}`)
    }
  }
}
