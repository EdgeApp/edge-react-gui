/**
 * The few CouchDB calls the control server makes, over `fetch`,
 * so the package needs no dependency.
 */

export interface CouchDoc {
  _id: string
  _rev?: string
  [key: string]: unknown
}

export interface CouchClient {
  /** Every leaf revision of a document, deleted ones included. */
  leafRevs: (db: string, id: string) => Promise<string[]>
  /** Removes the given revisions, so no trace of them is left. Callers batch with `purgeBatches`. */
  purge: (db: string, revs: Record<string, string[]>) => Promise<void>
  /** Inserts documents exactly as given, keeping their `_rev`. */
  insertExact: (db: string, docs: CouchDoc[]) => Promise<void>
  /** Every document matching a Mango selector. */
  find: (db: string, selector: object, fields?: string[]) => Promise<CouchDoc[]>
  get: (db: string, id: string) => Promise<CouchDoc | undefined>
  /** Writes a new revision of a document. */
  put: (db: string, doc: CouchDoc) => Promise<void>
  remove: (db: string, id: string, rev: string) => Promise<void>
  /**
   * Deletes every document of one partition, reading no other, and answers
   * how many there were.
   */
  removePartition: (db: string, partition: string) => Promise<number>
  /** The name of every database. */
  databases: () => Promise<string[]>
  /**
   * Brings a view up to date, for readers that take it as it is. A
   * partitioned one is asked for one partition.
   */
  updateView: (
    db: string,
    design: string,
    view: string,
    partition?: string
  ) => Promise<void>
}

export class CouchError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

type Fetch = typeof fetch

const PAGE_SIZE = 1000
/** CouchDB's `[purge] max_document_id_number` and `max_revisions_number`. */
const PURGE_MAX_IDS = 100
const PURGE_MAX_REVS = 1000

/** Splits a purge into requests CouchDB accepts. */
export function purgeBatches(
  revs: Record<string, string[]>
): Array<Record<string, string[]>> {
  const batches: Array<Record<string, string[]>> = []
  let batch: Record<string, string[]> = {}
  let ids = 0
  let count = 0
  for (const [id, list] of Object.entries(revs)) {
    for (let i = 0; i < list.length; i += PURGE_MAX_REVS) {
      const part = list.slice(i, i + PURGE_MAX_REVS)
      if (
        batch[id] != null ||
        ids + 1 > PURGE_MAX_IDS ||
        count + part.length > PURGE_MAX_REVS
      ) {
        if (ids > 0) batches.push(batch)
        batch = {}
        ids = 0
        count = 0
      }
      batch[id] = part
      ids += 1
      count += part.length
    }
  }
  if (ids > 0) batches.push(batch)
  return batches
}

/**
 * Makes a client from a URL like `http://admin:secret@127.0.0.1:5984`.
 * The credentials move into a header, since `fetch` refuses them in a URL.
 */
export function makeCouchClient(
  couchUrl: string,
  fetchImpl: Fetch = fetch
): CouchClient {
  const url = new URL(couchUrl)
  const headers: Record<string, string> = {
    accept: 'application/json',
    'content-type': 'application/json'
  }
  if (url.username !== '') {
    const user = decodeURIComponent(url.username)
    const pass = decodeURIComponent(url.password)
    headers.authorization =
      'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64')
  }
  url.username = ''
  url.password = ''
  const base = url.toString().replace(/\/$/, '')

  async function request(
    method: string,
    path: string,
    body?: unknown
  ): Promise<unknown> {
    const response = await fetchImpl(`${base}/${path}`, {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body)
    })
    const text = await response.text()
    if (!response.ok) {
      throw new CouchError(
        response.status,
        `CouchDB ${method} ${path.split('?')[0]}: ${response.status} ${text}`
      )
    }
    return text === '' ? undefined : JSON.parse(text)
  }

  const docPath = (db: string, id: string): string =>
    `${encodeURIComponent(db)}/${encodeURIComponent(id)}`

  return {
    async leafRevs(db, id) {
      try {
        const rows = (await request(
          'GET',
          `${docPath(db, id)}?open_revs=all`
        )) as Array<{ ok?: CouchDoc }>
        const revs: string[] = []
        for (const row of rows) {
          if (row.ok?._rev != null) revs.push(row.ok._rev)
        }
        return revs
      } catch (error: unknown) {
        if (error instanceof CouchError && error.status === 404) return []
        throw error
      }
    },

    async purge(db, revs) {
      if (Object.keys(revs).length === 0) return
      await request('POST', `${encodeURIComponent(db)}/_purge`, revs)
    },

    async insertExact(db, docs) {
      if (docs.length === 0) return
      const rows = (await request(
        'POST',
        `${encodeURIComponent(db)}/_bulk_docs`,
        { docs, new_edits: false }
      )) as Array<{ id: string; error?: string; reason?: string }>
      const failed = rows.filter(row => row.error != null)
      if (failed.length > 0) {
        throw new CouchError(
          500,
          `CouchDB ${db}: ${failed.length} documents not written, first ${
            failed[0].id
          }: ${String(failed[0].error)}`
        )
      }
    },

    async find(db, selector, fields) {
      const docs: CouchDoc[] = []
      let bookmark: string | undefined
      while (true) {
        const reply = (await request(
          'POST',
          `${encodeURIComponent(db)}/_find`,
          { selector, fields, limit: PAGE_SIZE, bookmark }
        )) as { docs: CouchDoc[]; bookmark?: string }
        docs.push(...reply.docs)
        if (reply.docs.length < PAGE_SIZE) return docs
        bookmark = reply.bookmark
      }
    },

    async get(db, id) {
      try {
        return (await request('GET', docPath(db, id))) as CouchDoc
      } catch (error: unknown) {
        if (error instanceof CouchError && error.status === 404) return
        throw error
      }
    },

    async put(db, doc) {
      await request('PUT', docPath(db, doc._id), doc)
    },

    async remove(db, id, rev) {
      await request(
        'DELETE',
        `${docPath(db, id)}?rev=${encodeURIComponent(rev)}`
      )
    },

    async removePartition(db, partition) {
      const at = encodeURIComponent(db)
      let removed = 0
      while (true) {
        const { rows } = (await request(
          'GET',
          `${at}/_partition/${encodeURIComponent(
            partition
          )}/_all_docs?limit=${PAGE_SIZE}`
        )) as { rows: Array<{ id: string; value: { rev: string } }> }
        if (rows.length === 0) return removed
        const replies = (await request('POST', `${at}/_bulk_docs`, {
          docs: rows.map(({ id, value }) => ({
            _id: id,
            _rev: value.rev,
            _deleted: true
          }))
        })) as Array<{ error?: string }>
        // No id here, since a partition can be a login's:
        const failed = replies.filter(reply => reply.error != null)
        if (failed.length > 0) {
          throw new CouchError(
            500,
            `CouchDB ${db}: ${failed.length} documents not deleted: ${String(
              failed[0].error
            )}`
          )
        }
        removed += rows.length
        if (rows.length < PAGE_SIZE) return removed
      }
    },

    async databases() {
      return (await request('GET', '_all_dbs')) as string[]
    },

    async updateView(db, design, view, partition) {
      const at =
        partition == null ? '' : `_partition/${encodeURIComponent(partition)}/`
      await request(
        'GET',
        `${encodeURIComponent(
          db
        )}/${at}_design/${design}/_view/${view}?limit=1&update=true`
      )
    }
  }
}
