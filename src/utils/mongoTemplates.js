/**
 * mongoTemplates.js — starter commands for the Mongo command editor.
 *
 * The editor opens on an empty box, which is the worst possible prompt for a
 * language whose syntax nobody holds in their head. Nobody remembers whether
 * $lookup takes `localField` or `local`, or which way round $unwind's `path`
 * goes. Valentina and Studio 3T both ship a template list for exactly this
 * reason, and the cost of shipping one is a table of strings.
 *
 * Two deliberate constraints on the command text:
 *
 *   - Keys and string values are DOUBLE-quoted, i.e. the arguments are strict
 *     JSON. Real mongosh is lenient and accepts bare keys, but this app's own
 *     shorthand parser (server/drivers/mongoQuery.js) parses with JSON.parse
 *     rather than eval — a query box that evals its input is a remote code
 *     execution hole. Templates that only work in mongosh would therefore be
 *     templates that fail the moment you press Run here.
 *   - Placeholders are <angle-bracketed> and never appear bare where a JSON
 *     value is expected, only inside quotes or as the collection name. So a
 *     template stays machine-checkable: strip the brackets and it parses.
 *
 * A few commands (getIndexes, stats, explain, bulkWrite, findOneAndUpdate) are
 * valid shell but are not yet in the runner's op whitelist. They stay in the
 * list because the editor is also where people compose a command to paste into
 * mongosh, and dropping them would make the Basic group useless.
 */

export const MONGO_TEMPLATES = [
  // ---- Basic -------------------------------------------------------------
  {
    id: 'basic-find-one',
    group: 'Basic',
    label: 'Find one document',
    description: 'Fetch a single matching document instead of a cursor.',
    command: 'db.<collection>.findOne({ "<field>": "<value>" })',
  },
  {
    id: 'basic-find-projection',
    group: 'Basic',
    label: 'Find with projection',
    description: 'Return only the fields you need; "_id": 0 drops the id column.',
    command: 'db.<collection>.find({ "<field>": "<value>" }, { "<field>": 1, "_id": 0 }).limit(20)',
  },
  {
    id: 'basic-count',
    group: 'Basic',
    label: 'Count matching documents',
    description: 'countDocuments scans for an exact count, unlike the estimated count.',
    command: 'db.<collection>.countDocuments({ "<field>": "<value>" })',
  },
  {
    id: 'basic-distinct',
    group: 'Basic',
    label: 'Distinct values of a field',
    description: 'The quickest way to see what values a field actually holds.',
    command: 'db.<collection>.distinct("<field>", { "<filterField>": "<value>" })',
  },
  {
    id: 'basic-indexes',
    group: 'Basic',
    label: 'List indexes',
    description: 'Every index on the collection, including the implicit _id one.',
    command: 'db.<collection>.getIndexes()',
  },
  {
    id: 'basic-explain',
    group: 'Basic',
    label: 'Explain a query',
    description: 'executionStats shows docs examined vs returned — the ratio that exposes a missing index.',
    command: 'db.<collection>.find({ "<field>": "<value>" }).explain("executionStats")',
  },
  {
    id: 'basic-stats',
    group: 'Basic',
    label: 'Collection stats',
    description: 'Document count, storage size and average document size.',
    command: 'db.<collection>.stats()',
  },

  // ---- Query -------------------------------------------------------------
  {
    id: 'query-range',
    group: 'Query',
    label: 'Filter by a numeric range',
    description: 'Half-open range: $gte includes the lower bound, $lt excludes the upper.',
    command: 'db.<collection>.find({ "<numericField>": { "$gte": 10, "$lt": 100 } }).limit(20)',
  },
  {
    id: 'query-regex',
    group: 'Query',
    label: 'Filter by a regular expression',
    description: '"$options": "i" makes it case-insensitive; anchor with ^ to keep an index usable.',
    command: 'db.<collection>.find({ "<field>": { "$regex": "^<pattern>", "$options": "i" } }).limit(20)',
  },
  {
    id: 'query-array-element',
    group: 'Query',
    label: 'Filter on an array element',
    description: '$elemMatch requires ONE element to satisfy every condition; separate keys would let different elements each satisfy one.',
    command: 'db.<collection>.find({ "<arrayField>": { "$elemMatch": { "<field>": "<value>", "<numericField>": { "$gt": 0 } } } }).limit(20)',
  },
  {
    id: 'query-nested-field',
    group: 'Query',
    label: 'Filter on a nested field',
    description: 'Dotted paths reach into subdocuments and must be quoted.',
    command: 'db.<collection>.find({ "<parent>.<child>": "<value>" }).limit(20)',
  },
  {
    id: 'query-page',
    group: 'Query',
    label: 'Sort, skip and limit (paging)',
    description: 'Page 3 of 20. Sort on an indexed field — a large skip re-walks every skipped document.',
    command: 'db.<collection>.find({}).sort({ "<field>": -1 }).skip(40).limit(20)',
  },
  {
    id: 'query-in-nin',
    group: 'Query',
    label: 'Match a set with $in / $nin',
    description: 'Keep the sets small; a long $in list is a long index scan.',
    command: 'db.<collection>.find({ "<field>": { "$in": ["<valueA>", "<valueB>"] }, "<otherField>": { "$nin": ["<valueC>"] } }).limit(20)',
  },
  {
    id: 'query-exists',
    group: 'Query',
    label: 'Field exists and is not null',
    description: '$exists alone still matches an explicit null, which is rarely what "has a value" means.',
    command: 'db.<collection>.find({ "<field>": { "$exists": true, "$ne": null } }).limit(20)',
  },

  // ---- Aggregation -------------------------------------------------------
  {
    id: 'agg-match-group-sum',
    group: 'Aggregation',
    label: 'Match then group with a sum',
    description: '$match first so the group stage sees fewer documents and can still use an index.',
    command: 'db.<collection>.aggregate([{ "$match": { "<field>": "<value>" } }, { "$group": { "_id": "$<groupField>", "total": { "$sum": "$<numericField>" }, "count": { "$sum": 1 } } }, { "$sort": { "total": -1 } }])',
  },
  {
    id: 'agg-lookup',
    group: 'Aggregation',
    label: 'Join another collection ($lookup)',
    description: 'preserveNullAndEmptyArrays keeps unmatched rows — without it $unwind silently turns the join into an inner join.',
    command: 'db.<collection>.aggregate([{ "$lookup": { "from": "<otherCollection>", "localField": "<localField>", "foreignField": "_id", "as": "<joined>" } }, { "$unwind": { "path": "$<joined>", "preserveNullAndEmptyArrays": true } }, { "$limit": 20 }])',
  },
  {
    id: 'agg-unwind',
    group: 'Aggregation',
    label: 'Unwind an array and count',
    description: 'One output document per array element, then group to count each distinct element.',
    command: 'db.<collection>.aggregate([{ "$unwind": "$<arrayField>" }, { "$group": { "_id": "$<arrayField>.<child>", "count": { "$sum": 1 } } }, { "$sort": { "count": -1 } }, { "$limit": 20 }])',
  },
  {
    id: 'agg-project',
    group: 'Aggregation',
    label: 'Reshape documents ($project)',
    description: 'Rename, flatten a nested field and compute a new one in a single stage.',
    command: 'db.<collection>.aggregate([{ "$project": { "_id": 0, "<field>": 1, "<alias>": "$<parent>.<child>", "<lineTotal>": { "$multiply": ["$<priceField>", "$<qtyField>"] } } }, { "$limit": 20 }])',
  },
  {
    id: 'agg-date-bucket',
    group: 'Aggregation',
    label: 'Bucket by month ($dateToString)',
    description: 'Grouping on the formatted string sorts chronologically because %Y-%m is big-endian.',
    command: 'db.<collection>.aggregate([{ "$group": { "_id": { "$dateToString": { "format": "%Y-%m", "date": "$<dateField>" } }, "count": { "$sum": 1 }, "total": { "$sum": "$<numericField>" } } }, { "$sort": { "_id": 1 } }])',
  },
  {
    id: 'agg-facet',
    group: 'Aggregation',
    label: 'Several summaries at once ($facet)',
    description: 'Each sub-pipeline sees the same input, so one pass answers questions that would otherwise be three queries.',
    command: 'db.<collection>.aggregate([{ "$facet": { "byStatus": [{ "$sortByCount": "$<field>" }], "totals": [{ "$group": { "_id": null, "total": { "$sum": "$<numericField>" } } }], "recent": [{ "$sort": { "<dateField>": -1 } }, { "$limit": 5 }] } }])',
  },
  {
    id: 'agg-top-n',
    group: 'Aggregation',
    label: 'Top N by frequency ($sortByCount)',
    description: '$sortByCount is $group + $sort in one stage — the shortest way to ask "which values are most common".',
    command: 'db.<collection>.aggregate([{ "$match": { "<field>": { "$exists": true } } }, { "$sortByCount": "$<groupField>" }, { "$limit": 10 }])',
  },

  // ---- Write -------------------------------------------------------------
  {
    id: 'write-insert-one',
    group: 'Write',
    label: 'Insert one document',
    description: 'Mongo generates _id if you leave it out.',
    command: 'db.<collection>.insertOne({ "<field>": "<value>", "<numericField>": 0 })',
  },
  {
    id: 'write-insert-many',
    group: 'Write',
    label: 'Insert many documents',
    description: 'Ordered by default: the batch stops at the first failure and earlier inserts stay.',
    command: 'db.<collection>.insertMany([{ "<field>": "<valueA>" }, { "<field>": "<valueB>" }])',
  },
  {
    id: 'write-update-one-set',
    group: 'Write',
    label: 'Update one document with $set',
    description: 'Without $set the update document REPLACES the whole document, dropping every unlisted field.',
    command: 'db.<collection>.updateOne({ "_id": "<id>" }, { "$set": { "<field>": "<value>" } })',
  },
  {
    id: 'write-update-many',
    group: 'Write',
    label: 'Update many documents',
    description: 'Run the same filter through find first — updateMany reports the count only after the fact.',
    command: 'db.<collection>.updateMany({ "<field>": "<value>" }, { "$set": { "<otherField>": "<value>" }, "$inc": { "<numericField>": 1 } })',
  },
  {
    id: 'write-upsert',
    group: 'Write',
    label: 'Upsert (insert if missing)',
    description: '$setOnInsert applies only on the insert path, so re-running does not reset the counter.',
    command: 'db.<collection>.updateOne({ "<field>": "<value>" }, { "$set": { "<otherField>": "<value>" }, "$setOnInsert": { "<numericField>": 0 } }, { "upsert": true })',
  },
  {
    id: 'write-delete-one',
    group: 'Write',
    label: 'Delete one document',
    description: 'Deletes the first match only — safer than deleteMany when the filter might be wrong.',
    command: 'db.<collection>.deleteOne({ "_id": "<id>" })',
  },
  {
    id: 'write-delete-many',
    group: 'Write',
    label: 'Delete many documents',
    description: 'An empty filter {} would empty the collection, so always state one.',
    command: 'db.<collection>.deleteMany({ "<field>": "<value>" })',
  },
  {
    id: 'write-bulk-write',
    group: 'Write',
    label: 'Mixed bulk write',
    description: 'Several kinds of write in one round trip; each entry names its own operation.',
    command: 'db.<collection>.bulkWrite([{ "updateOne": { "filter": { "_id": "<id>" }, "update": { "$set": { "<field>": "<value>" } }, "upsert": true } }, { "deleteMany": { "filter": { "<otherField>": "<value>" } } }])',
  },
  {
    id: 'write-find-one-and-update',
    group: 'Write',
    label: 'Find one and update atomically',
    description: '"returnDocument": "after" returns the updated document — the usual way to claim a job without a race.',
    command: 'db.<collection>.findOneAndUpdate({ "<field>": "<value>" }, { "$inc": { "<numericField>": 1 } }, { "returnDocument": "after" })',
  },
];

/** Templates in one group, case-insensitively; unknown group gives an empty list. */
export function templatesFor(group) {
  const want = String(group || '').trim().toLowerCase();
  if (!want) return [];
  return MONGO_TEMPLATES.filter((t) => t.group.toLowerCase() === want);
}

/**
 * Free-text search over label, description and group.
 *
 * Group is searchable because "aggregation" is what people type when they want
 * the whole group, and matching it to nothing would look broken.
 */
export function searchTemplates(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return MONGO_TEMPLATES;
  return MONGO_TEMPLATES.filter((t) =>
    `${t.label} ${t.description} ${t.group}`.toLowerCase().includes(q));
}
