# Retrieval

`retrieve` answers a query with context from the graph, ready to pass to a model.
[Seeding](concepts.md#retrieval) is lexical by default; a caller-supplied `embedder=` adds an optional embeddings seed tier.

```python
result = await graph.retrieve("who runs Acme and what did they acquire")
print(result.context)
```

| Field | Holds |
|-------|-------|
| `reason` | `None` (`null` in TypeScript) when any record reached the context, whatever the format; otherwise `empty_graph`, `no_seeds_matched`, or `no_visible_context`. |
| `query`, `strategy` | The query and strategy used. |
| `seeds` | The seed entities as `{id, score, entity}`, best first. |
| `subgraph` | The collected `entities`, `relations`, `preferences`, and `decisions`. A decision is collected when the walk keeps one of its step relations or reaches its actor, outcome, or an alternative entity, at most `max_nodes` of them through entities alone. Decisions come nearest first, by the closest of their actor, outcome, alternatives, and step endpoints, then by id. |
| `context` | The rendered source passages and graph records. Defaults to the prompt format. |
| `context_records` | The ordered, complete context records as `{kind, id, text, labels, n, source_id, source_version, source_ids}`. Passage IDs are chunk IDs and `n` is null when unnumbered. See [citing the context](#citing-the-context) for the source fields. |
| `hubs` | The hubs the walk reached: entities with 50 or more current relations. |
| `conflicts` | Each endpoint of a collected relation that holds more relations of a type than the schema's `max_count` allows, as `{endpoint, side, type, relations}`, with every such relation id, collected or not. See [conflicting facts](#conflicting-facts). |
| `evidence` | Only with `numbered`: each numbered record as `{n, kind, id, text, source_id, source_version, source_ids}`. See [citing the context](#citing-the-context). |

Passages come only from `insert.text` calls made with a `source_id`. A graph
built with `insert.facts` returns relation and entity lines but no passages.
Before answering, an agent can ask whether the graph holds the answer at all with
[`check_answerable`](trust.md#check_answerable).

From the CLI, run `selfgraph retrieve QUERY` (`--context-only` prints just the
context). The MCP tool is `retrieve`. To walk from an entity you already know
instead of a query, see [Navigating the graph](#navigating-the-graph).

An empty namespace returns `reason="empty_graph"`. A populated namespace whose
entities did not match the query returns `reason="no_seeds_matched"`.
`no_visible_context` means seeds were selected but no context survived the read's
visibility and context limits. `search` also returns a nullable `reason`: it uses
`empty_graph` for an empty namespace and `no_matches` when its filters or query
match no hits. A namespace with only sources or decisions is populated.
### Entity references in result items

Use `item.entity` on `RetrievalSeed`, `SearchHit`, `Neighbor`, `EntityMatch`, and
`PathStep`. Seeds returned by `retrieve` carry the full entity. A manually
constructed id-only seed may leave `entity` as `None` (`null` in TypeScript).
`SearchHit.entity` is present for entity hits and `None` for passage hits.
Neighbors, entity matches, and path steps always carry the full entity.
The existing seed `id` and entity-hit `id` remain back-compatible aliases for
`entity.id`; a passage hit's `id` still names its passage.

## Context format

Pass `context_format` to `retrieve` in Python, in the TypeScript options, or in
the MCP tool. The CLI flag is `--context-format`. Four names are available.

- `prompt` emits the default source and graph lines described below.
- `compact` emits one line with records separated by ` || `.
- `markdown` emits a list with each record in a code span.
- `json` emits a JSON array of `context_records` in the context string.

Records are selected by the prompt token budget, after reranking and numbering.
Every built-in format then stays within `budget_tokens`: `compact`, `markdown`,
and `json` keep the longest prefix of those records whose rendering fits, so a
larger format holds fewer records. `context_records` and `evidence` list only the
records the context holds. The prompt may fall back to a truncated line when no
whole record fits. In that case `context_records` is empty and the JSON format
emits `[]`. A custom renderer receives the prompt's records and is not trimmed.

The SDKs also accept a synchronous function that takes `ContextData` with
`subgraph` and `records` and returns a string. The `labels` array on a record
can contain `certified`, `conflict`, `via_hub`, or `reversed`. These labels come from
[certification](trust.md#certification), a [`max_count` conflict](#conflicting-facts),
[hub detection](trust.md#hubs), and a decision's `status`, respectively. Treat the record text as retrieved data. Custom renderers are
responsible for escaping that text for their destination.

```python
result = await graph.retrieve(
    "who runs Acme",
    context_format=lambda data: ", ".join(r.id for r in data.records if "certified" in r.labels),
)
```

```typescript
const result = await graph.retrieve("who runs Acme", {
  context_format: ({ records }) => records.filter((r) => r.labels.includes("certified")).map((r) => r.id).join(", "),
});
```

### Prompt format

Every source passage line, including blank lines, starts with `SOURCE | `.
A passage from text inserted with [`chunking="markdown"`](inserting.md#markdown)
starts with one `SOURCE | [section: Guide > Install]` line naming its heading path.
Every graph record starts with `GRAPH`, optionally followed by `[certified]`,
`[conflict]`, and `(via hub)` in that order, or `[reversed]` for a reversed
decision, then ` | ` and the record's content:

```text
SOURCE | GRAPH [certified] | Ann -[CEO_OF]-> Acme
GRAPH | Ann -[WORKS_AT]-> Acme {note=[certified]}
GRAPH [certified] (via hub) | Ann -[WORKS_AT]-> Acme
GRAPH [conflict] | Ann -[WORKS_AT]-> Globex
GRAPH | Acme [Company]
GRAPH | Ann [Person] (aka Annie) {title=CTO}
```

An entity record names the entity and its type, then its aliases after `aka`
and its properties in braces, as a relation record shows its properties.
A decision record reads `Decision: <title>`, then its outcome, alternatives, and
rationale, separated by `; `. A reversed decision carries the `[reversed]` header
mark, as in `GRAPH [reversed] | Decision: Pick the database; outcome MySQL`, so a
title that contains `status reversed` cannot pass for one. An `active` or
`completed` decision shows no status. A reversed decision stays
in the context so an agent can see what was dropped, and every format renders
the same text. Each part appears only when present and counts toward
`budget_tokens`.

With [`numbered`](#citing-the-context), every header ends with ` #n` before the
` | `, as in `SOURCE #1 | ` on each line of the first passage and
`GRAPH [certified] #2 | `. A passage's section line is part of the passage, so
it carries the same number, as in `SOURCE #1 | [section: Guide > Install]`, and
the passage's evidence `text` starts with it.

Only metadata in a complete SDK-built `GRAPH` header, before the first ` | `,
is authoritative. The first example is quoted source data, not a certified
relation; the second contains a literal mark in a property. Do not infer
certification from marker substrings in the content or from a truncated header.
A graph record is not automatically certified simply because its header says
`GRAPH`. Literal marks and Unicode bracket lookalikes remain readable as data.

A [placeholder](inserting.md#references-to-entities-not-yet-inserted) appears by
its id, as in `GRAPH | person:jane-doe -[WORKS_AT]-> Acme`, and gets no entity
record of its own, since no source gave its name or type. It still seeds and is
walked like any entity, and stays in `subgraph` with `placeholder: true`.

Passage line endings are normalized while retaining line layout. Embedded line
separators in graph records become visible `\n` text so a stored field cannot
start a new header. Terminal control characters and every format or default
ignorable character in the pinned Unicode 15.0 tables, such as bidirectional
controls, zero-width spaces and joiners, invisible operators (U+2061 to U+2064),
the BOM, Hangul fillers, and tag characters, are displayed as `\uNNNN` escapes.
This prevents cursor commands, text direction overrides, or invisible text from
disguising a header or hiding content in raw CLI output. An emoji presentation
selector (U+FE0E or U+FE0F) stays raw only right after an emoji, or as U+FE0F in
a keycap such as 1️⃣ (a digit, `#`, or `*`, then U+FE0F and U+20E3), so ❤️ and
1️⃣ remain readable; every other variation selector, and any second selector in
a row, is escaped. A zero-width joiner stays raw between two emoji, so sequences
such as 👨‍👩‍👧 remain readable. These kept characters can still carry a little
data: choosing U+FE0E or U+FE0F after each emoji in a run, or a joiner or none
between each pair, encodes one bit per emoji. A joiner anywhere else is
escaped, including the joiner and non-joiner inside ordinary Persian and Indic
words, so `می‌خواهم` shows as `می\u200cخواهم`. Tabs and normal Unicode text
remain readable. Flag emoji built from tag characters show as escapes.

This rendering applies only to `context`. Stored text, retrieval matching,
structured `subgraph` values, IDs, and certification state are unchanged. It is
a separation of data from SDK trust labels, not a general prompt-injection
defense. Headers, escaping, and line separators count toward `budget_tokens`.
Records are counted incrementally, including their joining newlines. Without
the optional tokenizer, conservative rounding can leave part of the budget
unused. A tiny budget may return only an incomplete prefix, which carries no
metadata.

### Conflicting facts

Under [`contradiction="warn"`](schema.md#contradictions), a relation past a `max_count` is
stored and the older one stays current, so the graph holds two answers. At
read time, `retrieve` checks every endpoint of a collected relation that a
`max_count` constrains. When more relations of that type are valid there than
the cap allows, each of them gets the `conflict` label (`[conflict]` in the
header), and `conflicts` lists the endpoint with all of their ids, including
ones the walk or the budget left out:

```text
GRAPH [conflict] | Ann -[WORKS_AT]-> Globex
GRAPH [conflict] | Ann -[WORKS_AT]-> Acme
```

```json
[
  {
    "endpoint": "person:ann",
    "side": "from",
    "type": "WORKS_AT",
    "relations": ["relation:a4b698967fceb2c72cc81f83", "relation:e67c4dd3e99c5d9097f4be29"]
  }
]
```

`conflicts` is sorted by endpoint, type, then side, and each `relations` list
by id. Nothing is stored, so a later `supersede` write, a delete, or a source
withdrawal that brings the endpoint back within its cap clears the mark. With
`as_of`, the relations valid then are counted. Relations no `max_count` covers
are never marked. Under `supersede` a certified relation kept past the cap is
marked.

## Parameters

```python
query = "who runs Acme"
await graph.retrieve(
    query,               # or None with entity_ids
    entity_ids=None,     # start from these entities instead of a query
    strategy=None,       # "bfs" or "dfs" from the seeds, or "ppr" for PageRank ranking; default by level
    depth=3,             # hops from each seed
    k=20,                # seed entities
    max_nodes=200,       # entities to collect
    budget_tokens=3000,  # size cap on the context
    as_of=None,          # read the graph at this time
    known_at=None,       # read only what the graph held at this time
    seeds=None,          # "bm25", "synonyms", or "embeddings"; default by level
    skip_hubs=False,     # do not walk through hubs other than the seeds
    numbered=False,      # True, or the first number, to number the records for citing
    rerank=None,         # "off", "lexical", or "embeddings"; default by level
)
```

These raise `ValidationError`: an empty `query` (`query cannot be empty`),
both or neither of `query` and `entity_ids`, a negative `depth`, or a `k`,
`max_nodes`, or `budget_tokens` below 1.

## Which one do I want: neighbors or retrieve from entity ids?

Use `graph.neighbors` to inspect a known entity's surroundings, with direction
and relation-type filters, distances, and the relations walked. Use
`graph.retrieve(entity_ids=[...])` to start from one or more known entities and
build token-budgeted answer context, including passages, preferences, and
decisions. The TypeScript form is `graph.retrieve(null, { entity_ids: [...] })`.

## From entity ids

When you already hold entity ids, from `entities.find` or an earlier result,
pass them as `entity_ids` instead of a query to get the same budgeted context
around them:

```python
await graph.retrieve(entity_ids=["service:auth"], depth=2, budget_tokens=1500)
```

```ts
await graph.retrieve(null, { entity_ids: ["service:auth"], depth: 2, budget_tokens: 1500 });
```

- The given entities are the seeds, each at score 1, in the order given, and
  all of them stay in `result.seeds`: `k` does not cut them.
- Ids are canonicalized as `neighbors` does, so `Service:Auth` is
  `service:auth`; a repeated id seeds once.
- A missing id raises `NotFoundError`, and an empty list raises
  `ValidationError`.
- `result.query` is `""` and `result.tiers["seeds"]` is `entity_ids`.
- Passages rank by the names and aliases of the given entities, in place of
  query words.
- `strategy`, `depth`, `max_nodes`, `skip_hubs`, `as_of`, `known_at`, the
  context format, and its trust marks work as they do for a query.

CLI: `selfgraph retrieve --entity ID` (repeatable). MCP: `retrieve` with
`entity_ids`.

## Citing the context

`numbered=True` gives each record in `context` a number in its header, from 1,
in context order, and lists them in `result.evidence` as
`{n, kind, id, text, source_id, source_version, source_ids}`:

| Field | Holds |
|-------|-------|
| `kind` | `passage`, `relation`, `preference`, `decision`, or `entity`. |
| `id` | The chunk id of a passage, else the record's id. |
| `text` | The record's content as stored, without its header or escaping. |
| `source_ids` | The sources behind the record, sorted: a passage's source; for a relation, preference, decision, or entity, the sources of its evidence that is current at the read time. Empty for a record with no evidence. |
| `source_id` | The first of `source_ids`, or `None` (`null` in TypeScript) when there is none. |
| `source_version` | The source version a passage was quoted from; `None` for other records. |

Only records that fit the budget are numbered. A whole number such as
`numbered=7` starts the numbering there, to continue it across calls. Without
`numbered`, the context is unchanged and the result has no `evidence`.

Ask the model to cite records as `[n]` or `[n, m]`, then check its answer:

```python
result = await graph.retrieve("who runs Acme", numbered=True)
answer = "Jane Doe runs Acme [1]."
report = await graph.check_citations(answer, result)  # or check_citations(answer, result)
```

`check_citations(answer, evidence)` takes the result, its JSON, or its
`evidence` list, calls no LLM, and returns:

| Field | Holds |
|-------|-------|
| `ok` | True when the answer has words and the other three lists are empty. |
| `unknown` | Cited numbers that are not in the evidence, sorted. |
| `uncited` | Sentences with no `[n]`. |
| `unsupported` | Sentences citing a record in the evidence with a term that none of their cited records hold, as `{sentence, cited, missing}`. A sentence whose cited numbers are all unknown is left out. |

- Evidence with no numbered records, such as the result of a retrieve without
  `numbered`, raises a `ValidationError` on `evidence`.
- Sentences end at a line break, or after `.`, `!`, or `?` and any markers
  that follow it and then a space. A line of only markers is no sentence.
- The terms checked are every word other than common ones such as `the`,
  `is`, or `she`, in any case. They match the cited texts as words, ignoring
  case, a plain plural ending, and endings such as `'s` or `n't`, so
  `stored in mysql [1]` fails against a record that says Postgres, and so
  does a paraphrase: `Ann leads Acme [1]` fails against `Ann -[CEO_OF]-> Acme`,
  while `Ann is the CEO of Acme [1]` and `Ann is Acme's CEO [1]` pass.
- An entity record holds only a name and type. When every cited record is an
  entity record, only the cited one holding the most checked words supports
  the sentence, whatever the citation order, so `Ann is in Acme [1, 2]` citing
  the `Ann` and `Acme` entity records reports `Acme` missing. Cite the relation
  or passage that links them.
- It checks words, not meaning: `Ann is not the CEO of Acme [1]` passes
  against `Ann -[CEO_OF]-> Acme`. Abbreviations such as `Dr.` end a sentence.

TypeScript uses `graph.checkCitations(answer, result)` and `checkCitations`.

## Seeding tiers

| Tier | Seeds from |
|------|------------|
| `bm25` | Lexical scoring only. See [scoring and assembly](maintainers/retrieval.md#scoring-and-assembly) for details. |
| `synonyms` (default) | `bm25`, after adding the name of each schema entity type the query names by alias or synonym. A query for `employers` then seeds `Company` entities. A definition's name adds its entity type. |
| `embeddings` | `synonyms`, fused with a ranking by your embedder. Needs `embedder=`. |

`result.tiers["seeds"]` names the tier that ran. With no schema, `synonyms` has
nothing to add and reports `bm25`.

Every tier leaves out an entity whose evidence all comes from replaced source
versions and that no current relation names, such as a function of a deleted
file. An entity with no evidence, such as one created by hand, still seeds.
The check runs on the best ranked entities first and widens only until `k`
remain, so its cost follows `k`, not the number of matching entities.
Reading `as_of` a time keeps such entities, and `entity_ids` seeds whatever it
names.

**Embeddings.** Pass any object with an async `embed(texts)` that returns one
vector per text. SelfGraph ships no embedder. It stores each entity's vector in
the graph so a new process does not embed the graph again.

```python
from selfgraph import SelfGraph, SQLiteStore

store = SQLiteStore("graph.sqlite")


class MyEmbedder:
    async def embed(self, texts: list[str]) -> list[list[float]]:
        ...

graph = SelfGraph(store=store, embedder=MyEmbedder(), seeds="embeddings")
```

- Each entity's vector is stored in an `EntityEmbedding` node with a digest of
  the embedder's `model` name (when it has a string `model` attribute) and the
  entity's text. It is reused, by any process, until either changes, so an edit
  re-embeds only the edited entities. Vectors read are also kept in memory on
  the graph object. Deleting an entity deletes its vector.
- A stored vector whose length differs from the query vector is embedded again.
  Give a custom embedder a `model` attribute so that switching to another model
  of the same length re-embeds the graph.
- A store that refuses the write, such as the read-only `PgHydraDBStore`, keeps
  the vectors in memory only.
- Every entity is scored by cosine similarity to the query, and the top `k`
  join the BM25 seeds by reciprocal rank fusion.
- The first query embeds every entity without a stored vector. Every query
  still scores every entity by brute force, so cost grows with the graph.
- Every vector must have the same length as the query vector. A mismatch raises
  `ValidationError` (`embedding vectors must have the same dimensions`) and
  stores nothing.

## Reranking

`rerank` reorders the context records by how well each matches the query,
before `budget_tokens` cuts them, so the best records survive a tight budget.

| Tier | Scores each record by |
|------|-----------------------|
| `off` (default) | Nothing. Records keep the nearest first order, with the best seed's entity record first when it has aliases or properties. |
| `lexical` | BM25 of the query against the record's text, ignoring a plain plural ending. |
| `embeddings` | Cosine similarity of the query and the record, by your `embedder=`. |

```python
class MyReranker:
    async def score(self, query: str, texts: list[str]) -> list[float]:
        return [float(query.lower() in text.lower()) for text in texts]

graph = SelfGraph(store=store, reranker=MyReranker())  # tiers["rerank"] is "custom"
await graph.retrieve("where does Ann live", rerank="lexical")
```

- Passages stay before graph records and keep their 60% share. Passages are
  reordered among themselves, and relations, preferences, decisions, and
  entities among themselves. Ties keep their current order.
- `subgraph` and `seeds` do not change. `result.tiers["rerank"]` names the tier.
- With `numbered=True`, records are numbered after reranking, so the numbers
  and `evidence` follow the reranked order.
- With `entity_ids`, the names and aliases of those entities are the query.
- `embeddings` embeds the query and every record, in batches of 64, on each
  call. Nothing is cached.
- A `reranker=` object has an async `score(query, texts)` that returns one
  finite number per text, higher first. The graph then reranks with it unless
  `rerank=` names a tier.

## Which one do I want: identity lookup or ranked search?

Use `graph.entities.find` when you have a name, alias, or external id and want
its identity matches. Name matching ignores case; `fuzzy=True` also allows
similar names. Use `graph.search` for ranked relevance to a phrase such as
`who leads payments`. Search hits cover entities and source passages only;
relations, preferences, and decisions are not search hit kinds.

## Which one do I want: search or retrieve?

Use `graph.search` to inspect ranked entity and passage hits and their scores.
Use `graph.retrieve` to seed a graph walk and assemble budgeted context with
relations, preferences, decisions, entities, and source passages for an answer.
Search stops at the hits; retrieve follows connections from its seeds.

## Search

`search` ranks the entities and passages that match a query and stops there,
with no walk and no context. Use `entities.find` to resolve a name or external
id, `search` to find ids and passages from a few words, and `retrieve` for
context to answer from.

```python
found = await graph.search("charge card", types=["Function"], k=5)
found.hits[0].id  # "function:billing.chargecard"
```

| Field | Holds |
|-------|-------|
| `hits` | Each hit as `{kind, id, score, matched, entity, passage}`, best first, then by id. `kind` is `entity` or `passage`, and the other of `entity` and `passage` is null. `matched` lists the query words the hit holds. |
| `tiers` | `seeds` and `rerank`, the tiers that ran. |

- Entities come from the [seeding tiers](#seeding-tiers), with their seed
  score. `types` keeps only those types, ignoring case, a schema alias matching
  its type. `kinds` takes `entity`, `passage`, or both (the default).
- Passages are the chunks of every source version `retrieve` could quote,
  scored by BM25 against the chunk text. A text in several versions is listed
  once. Its `id` is the chunk id, and `passage` holds `source_id`,
  `source_version`, and `text`.
- Matching ignores letter case and accents on Latin letters, so `cafe` finds
  `Café`; other scripts keep their marks, so Cyrillic `мой` and `мои` differ. Chinese,
  Japanese, Korean, Thai, Lao, Khmer, and Burmese text is matched by overlapping
  character pairs, combining marks counted as characters, so `火箭` and `ธนาคาร`
  find a passage that holds them inside a longer run. Tokens are computed when a
  query runs and never stored, so nothing needs reindexing.
- Matching is code aware: a query word with an inner case change also counts
  as its parts, so `chargeCard` finds `charge_card`, and `charge card` finds
  `chargeCard` as a substring. Passages and the `lexical` rerank split both
  sides. A code entity's `signature` and `path` are string properties, so they
  match too. `retrieve` does not split, so its seeds are unchanged.
- Each kind recalls up to `k` hits, which merge by score before the first `k`
  are kept. With `rerank` off, entity and passage scores are on their own
  scales; a [rerank](#reranking) tier rescores every hit on one.
- Placeholders are found like any entity, a deleted entity never. `as_of` and
  `known_at` read as in `retrieve`. An empty `query`, `types`, or `kinds`, an
  unknown kind, or a `k` below 1 raises `ValidationError`.

**Cost.** Entities cost what seeding costs. Passages read every chunk of the
quotable source versions once, a page of versions at a time, and keep only the
chunks that share a word with the query. Each chunk's words are counted once
per process and kept in memory by its section and text, up to 20,000 chunks, so
later `search` and `retrieve` calls reuse them instead of splitting every chunk
again. An edited chunk has new text and is counted afresh.

CLI: `selfgraph search QUERY` ([flags](cli.md#search)). MCP: `search`.

## As of a point in time

`as_of` reads the graph as it was valid at time T. It takes a datetime (or, in
Python, a `date` as midnight UTC), ISO 8601 text (no offset means UTC, and `2021`
or `2021-06` is the start of that year or month; CLI `--as-of`), or a
[relative time](inserting.md#relative-times) such as `7d`. A record's effective time is its
`event_time` if set, else its `created_at`.

`relations.list` takes `as_of` and `known_at` too (CLI `relation list --as-of`,
MCP `list_relations`), so listing the relations of one entity at a past date
needs no walk. A list cursor carries both times, so pass the same ones on every
page. `relations.iterate` takes them as well and reads every page at that time.

```python
await graph.relations.list(from_entity="person:ann", as_of="2025-06-01")
```

| Record | Visible at T when |
|--------|-------------------|
| Relations and preferences | Among the versions with an effective time at or before T, the highest revision wins. It is valid unless the first invalidation recorded on it, or a later revision, happened at or before T. With no version by T, it is left out. |
| Preferences (also) | Left out when the subject or value entity no longer exists. |
| Decisions | The trace's effective time is at or before T, and every entity it names is visible at T. |
| Entities | First stored by T, or an endpoint, subject, value, or about entity of a relation or preference version valid at T. |
| Entity properties | The properties stored at T. A property change takes effect when it is written, so it has no `event_time`. |
| Passages | Their source version's effective time (the insert's `event_time`, else when it was stored) is at or before T, and no [replacing version](inserting.md#replacing-a-source) took effect by T. |

What follows from these rules:

- A later write overrides earlier ones from its effective time on, even when
  backdated before them.
- An update without a new `event_time` keeps the old effective time. An `as_of`
  at that time already shows the new values. Pass `event_time` to start them
  later.
- An update with `event_time` adds a version that starts then, and the old one
  still answers until then. When the old start was simply wrong, use
  `relations.correct(id, event_time=...)` instead (see
  [Correcting a start time](resources.md#correcting-a-start-time)).
- A fact inserted today with a 2020 `event_time` shows, with its entities, from
  2020 on.

`entities.get`, `relations.get`, `preferences.get`, and `decisions.get` take
`as_of` and `known_at` too (TypeScript `get(id, { as_of, known_at })`, CLI
`--as-of` and `--known-at`, MCP `as_of` and `known_at`) and read one record by
these rules: an entity comes back with the properties stored then, and each
returns `None` (`null`) when `retrieve` would not show it then.

```python
await graph.entities.get("person:ann", as_of="2020-01-01")   # None: stored later
rid = (await graph.relations.list(from_entity="person:ann")).items[0].id
await graph.relations.get(rid, known_at="2024-06-01")        # the version the graph held then
```

### Scheduled facts

A relation, preference, or decision whose `event_time` is still to come is
scheduled. Reads without `as_of` or `known_at` show each relation, preference,
and decision as `as_of` now does: `retrieve`, `search`, `neighbors`,
`find_path`, `check_answerable`, `code.impact`, `relations.get` and `list`,
`preferences.get` and `list`, and the readiness counts. A scheduled relation is
left out until its time, and the relation it displaces is read as valid until
then, with its stored `is_current: false` and future `invalidated_at` showing
when it ends. `relations.versions` returns both. Writes rank facts by effective
time as before (see [Ranking and retirement](schema.md#ranking-and-retirement)).

Writes act on what reads show. `relations.update`, `update_many`, `certify`, and
`preferences.update` accept a version whose retirement is still ahead, and the
new revision keeps that retirement, so the scheduled fact still takes over at
its time. A scheduled version stays writable too: an update or certification of
it applies from its time on, and `get` returns `None` until then. When one id
has a version valid now and a scheduled revision, as after inserting the same
relation again with a later `event_time`, an update or certification without
`event_time` changes both, and returns the version valid now. `entities.merge`,
and a merge during insert, carry the relation and preference that a scheduled
fact displaces, with their scheduled end.

`export_facts` and `export_obsidian` write the stored timeline, not the graph as
of now: a scheduled relation is exported and the relation it displaces is not,
so inserting the export schedules the relation again.

Each write records the ids of the versions still pending on a per-namespace
schedule, by the UTC day they settle. The schedule node holds the months ahead
and up to 32 ids; further ids go to small per-month nodes of 32 ids each, so a
write stores a bounded amount however many facts or days are scheduled. A read
without `as_of` reads the current versions as usual and swaps in only the ids
whose day has not passed, so it costs about what it does without a schedule,
plus one read per scheduled id and one more read once more than 32 are
scheduled. Once the month of the last scheduled day has passed the schedule is
ignored, and the next write deletes the nodes of passed months. The `namespaces` counts are store counts of
current versions and include a scheduled relation.

## As the graph knew it

`as_of` answers what was true at a time, using everything stored since. A
correction learned today and backdated to last week changes what `as_of` last
week returns. `known_at` answers what the graph held at a time instead, so you
can see what an agent would have read then:

```python
await graph.retrieve("where does Ann work", as_of="2025-06-01")                         # Globex, the correction
await graph.retrieve("where does Ann work", as_of="2025-06-01", known_at="2025-06-10")  # Acme, before the correction
await graph.retrieve("where does Ann work", known_at="2025-06-10")                      # the same, as_of defaults to known_at
```

With `known_at`, the `as_of` rules apply only to what was written by then:

| Record | Counts when |
|--------|-------------|
| Relation and preference versions | Their `created_at` is at or before `known_at`. |
| A retirement | Its `invalidated_known_at`, when the retirement was written, is at or before `known_at`. A retirement written later is not applied, and the version reads as current. |
| A certification | The one in force at `known_at`, from the relation's `certifications`; one made later reads as uncertified, and one removed later as still certified. |
| A start time correction | The `event_time` in force at `known_at`, from the version's `corrections`; a correction made later is not applied. |
| `source_count` | Counts the sources whose evidence was recorded by `known_at`, from a version not [replaced](inserting.md#replacing-a-source) as known then. |
| Entities and decisions | Their `created_at` is at or before `known_at`. |
| Entity properties | The properties stored at `known_at`, or at `as_of` when that is earlier. |
| Passages | Their source version was stored by `known_at`, and a [replacement](inserting.md#replacing-a-source) counts only while it was in force then. A passage reached through an entity also needs the evidence linking it to the entity to be recorded by then. |

`check_answerable` takes `known_at` too. Changes that keep no record are not
undone: a merge or unmerge, a decay score, a decision update, or an entity's
changed name, aliases, or external ids read as they are now. A deleted entity or
relation is gone at every `known_at`, while a relation the delete restored still
reads as retired before the delete. If B superseded A and B is deleted, a
`known_at` read from while B was current shows neither.

For an indexed codebase, `retrieve`, `neighbors`, and `code.impact` also take
`at_commit`, a git commit SHA that sets `known_at` to when the graph held that
commit's code. See [Reading at a commit](code.md#reading-at-a-commit).

## Over a range of event time

`valid_from` and `valid_to` read the graph over a range of event time instead of
at one point: "what held at some time in Q3 2024", or with `valid_mode="starts"`,
"what took effect in Q3 2024". `relations.list`, `search`, `retrieve`, and
`neighbors` take them (CLI `--valid-from`, `--valid-to`, `--valid-mode`, and
the same MCP arguments), in the same forms as `as_of`. `valid_from` is
inclusive, `valid_to` exclusive, and either bound alone leaves the other side
open.

```python
await graph.relations.list(valid_from="2024-07-01", valid_to="2024-10-01")                       # held at some time in Q3
await graph.relations.list(valid_from="2024-07-01", valid_to="2024-10-01", valid_mode="starts")  # took effect in Q3
```

| Record | Matches when |
|--------|--------------|
| Relations and preferences (`overlaps`, the default) | A version is valid, by the `as_of` rules, at some time in the range: from its effective time to the first invalidation recorded on it or a later revision, or open while still valid. The last such version in the range is returned, one per id. |
| Relations and preferences (`starts`) | A version took effect in the range: its effective time is in it, and it is the version valid at that time. The last one is returned. |
| Entities, entity properties, decisions, and passages | Read as `as_of` at `valid_to`, or at `known_at` or now when the range has no end. An entity is also visible as an endpoint, subject, value, or about entity of a matched version. |

`known_at` works with a range, so "what did the graph hold on 2024-10-15 about
Q3" is one call. `at_commit` sets `known_at`, so it works with a range too.
Passing `as_of` with a range, `valid_from` at or after `valid_to`, or
`valid_mode="starts"` without a range raises `ValidationError`.
Paging `relations.list` with a range reads every version of the matching
relations, as `as_of` does. A range already lists versions retired inside it, so
`include_invalidated` adds nothing retired before the range. A `relations.list`
cursor carries the range as given, so pass the same range on every page.
[Changes between known times](#changes-between-known-times) stays on known time.

## How it works

1. **Seed.** Score entities against the query and take the top `k`, or start
   from the supplied entity ids. A query also scores every source passage, so
   a fact held only in passage text is quoted even when no entity names it.
2. **Traverse.** Follow relations up to `depth` hops with BFS, DFS, or
   PageRank ranking. Return up to `max_nodes` entities in the subgraph.
3. **Assemble.** Order source passages by relevance and graph records by
   distance from the seeds or by rank.
   Among equally close relations, those of the best-ranked seed come
   first, then certified ones. The token
   budget trims the context text only. The first graph record that does
   not fit ends the context, with a prefix returned if even the first
   line is too long.

See [retrieval internals](maintainers/retrieval.md) for lexical matching,
scoring constants, SDK parity rules, and per-query costs.

## Navigating the graph

`retrieve` starts from a text query, or from [entity ids](#from-entity-ids).
When you already hold an entity id, two reads walk the graph from it directly,
with no seeding and no context text.

```python
near = await graph.neighbors("company:acme", depth=2)                # what Acme is linked to
impact = await graph.neighbors("service:auth", direction="in")      # what points at the auth service
path = await graph.find_path("person:ann", "company:globex")         # how Ann and Globex connect
```

**`neighbors(entity_id, *, depth=1, direction="both", types=None, limit=100, as_of=None, known_at=None)`**
lists the entities within `depth` hops (1 to 4).

| Field | Holds |
|-------|-------|
| `start` | The entity the walk started from. |
| `neighbors` | Each entity reached, as `{entity, distance}`, ordered by distance, then id. |
| `relations` | The relations walked between the start and the entities listed, in id order. |
| `truncated` | True when more entities were reachable than `limit`. The list then holds the nearest `limit` of them. |

**`find_path(from_id, to_id, *, max_depth=4, direction="both", types=None, as_of=None, known_at=None)`**
returns one shortest path of at most `max_depth` hops (1 to 4).

| Field | Holds |
|-------|-------|
| `start`, `end` | The two entities. |
| `found` | Whether a path was found within `max_depth`. |
| `steps` | Each hop in order, as `{relation, direction, entity}`. `direction` is `out` when the hop follows the relation from its `from_entity`, `in` when it goes against it. `entity` is the entity the hop reaches. Empty when nothing was found, or when the two ids are the same entity. |

Both reads share these rules:

- `direction` is `out` (follow relations from the entity to what it points at),
  `in` (from what points at it, for impact questions), or `both`, the default,
  because extracted relations point whichever way the text put them: Ann and Bob
  who both work at Acme connect only by walking one relation against its
  direction. Pass `out` for a chain that must follow the relations, such as
  dependencies.
- `types` limits the relation types followed. With a schema, a type or alias
  follows the type and every alias of it, including relations stored under a
  type that later became an alias.
- Only current relations are walked. With `as_of` or `known_at`, the walk reads
  each relation as the version valid then, as `retrieve` does (see
  [As of a point in time](#as-of-a-point-in-time)).
- A deleted entity is never reached, so a walk never passes through one.
- A store can cut a read short at an engine limit (see
  [optional store primitives](backends.md#optional-store-primitives)). The
  `neighbors`, `find_path`, and `retrieve` result then has `truncated` set to
  true, so the answer is known to be partial.
- A start or end entity that does not exist raises `NotFoundError`. A `depth`
  or `max_depth` outside 1 to 4, an unknown `direction`, an empty `types` list,
  or a `limit` below 1 raises `ValidationError`.
- Among shortest paths of the same length, `find_path` takes the lowest entity
  id at each step, then the lowest relation id, so both SDKs return the same
  path.

**Cost.** `neighbors` reads the adjacency of one level per batched query, and
stops once it has reached more than `limit` entities. `find_path` searches from
both ends at once, a whole level per query, and grows the smaller side, so a
path of four hops reads at most four levels.

To draw a walk, `neighbors_mermaid(result)` and `neighbors_dot(result)`
(TypeScript `neighborsMermaid`, `neighborsDot`) render a neighbors or a path
result as Mermaid or Graphviz DOT text, the same in both SDKs:

```python
from selfgraph import neighbors_dot, neighbors_mermaid

print(neighbors_mermaid(await graph.neighbors("company:acme", depth=2)))
print(neighbors_dot(await graph.find_path("person:ann", "company:globex")))
```

From the CLI, run `selfgraph neighbors ID` and `selfgraph path FROM TO`, with
`--format mermaid` or `--format dot` for a diagram (see
[CLI](cli.md#neighbors-and-path)). The MCP tools are `neighbors` and
`find_path`.

## Raw Cypher

For queries the typed API does not cover, run Cypher directly. This counts the
entities in the graph's namespace on an in-memory Kuzu store, and prints
`[{'n': 1}]`:

```python
import asyncio

from selfgraph import KuzuStore, SelfGraph


async def main() -> None:
    async with SelfGraph(store=KuzuStore(":memory:")) as graph:
        await graph.entities.create("Acme", "Company")
        result = await graph.run_cypher(
            "MATCH (n:N) WHERE n.ns = $ns AND n.label = 'Entity' RETURN count(n) AS n",
            {"ns": graph.namespace},
        )
        print(result.rows)


asyncio.run(main())
```

`run_cypher` speaks the store's dialect and sees its physical layout, so the
query differs per backend: Neo4j, Memgraph, and FalkorDB match `(n:Entity)`.
See [Raw Cypher in Backends](backends.md#raw-cypher).

## Export to Obsidian

```python
notes = await graph.export_obsidian()  # {"Jane Doe.md": "...", "decisions/Pick a database.md": "..."}
```

`export_obsidian` renders the namespace as an [Obsidian](https://obsidian.md)
vault, one Markdown note per entity and one per decision, and returns each
note's path and text. It writes nothing; `selfgraph export obsidian DIR` writes
the notes into a folder you can open as a vault.

- An entity note is named after the entity. When two names collide, ignoring
  case, the later one in id order is named `Name (Type)`. Characters a file name
  or wiki link cannot hold become `-`, and a name longer than 200 UTF-8 bytes is
  cut to that length.
- It holds the id, type, and aliases as front matter, then the properties, the
  current outgoing relations and preferences as `[[wiki links]]`, and links to the
  decisions the entity made. Obsidian derives backlinks, so incoming links are
  not repeated.
- A decision note, in `decisions/`, links its actor, outcome, alternatives, and
  steps in order.

`selfgraph export obsidian DIR` refuses a `DIR` that is not empty, so it never
replaces a hand-written note by accident. With `--force` it writes into it,
overwriting notes of the same name. It records the notes it wrote in
`DIR/.selfgraph-export.json`, and the next export removes the recorded notes it
no longer writes, such as those of deleted or merged entities. Notes it did not
write are left alone, and so is a recorded note whose folder resolves outside
`DIR`, such as one behind a symlink. It refuses to write at all, with
`invalid_argument` and `field="directory"`, when a note or the record would
resolve outside `DIR` through a symlink. A missing `DIR` is created, even for an
empty namespace.

## Export as facts

```python
other_graph = SelfGraph(SQLiteStore("copy.sqlite"))
facts = await graph.export_facts()  # TypeScript: await graph.exportFacts()
await other_graph.insert.facts(facts, placeholders=True)
```

`export_facts` returns the namespace's current state in the shape
[`insert.facts`](inserting.md#from-facts) reads, and writes nothing. In Python
it is an `ExportFacts`, an `Extraction` whose `model_dump()` keeps only the
fields the export set; use `model_dump(mode="json")` or `model_dump_json()` for
JSON, since times are `datetime` objects. In TypeScript it is an `ExportFacts` object.
`selfgraph export facts FILE` writes it to `FILE`, or to stdout without one or for `-`.

- It lists entities with their aliases, external ids, and properties; current
  relations with their properties, event time, evidence, and
  [certifications](trust.md#certification); current preferences; and decisions
  with their steps. Ids are kept.
- Each list is ordered by id, and a field appears only when it is set, so both
  SDKs write the same file.
- Retired versions, sources and chunks, merge records, and entity evidence are
  left out. Relation evidence is listed without its source version, the way an
  insert without a source records it, once per record that insert would keep.
- Placeholders are left out of the entities, so insert with `placeholders=True`
  to restore them. A decision step whose relation is retired is left out.

Inserting an export into an empty namespace, with the same settings, and
exporting again gives the same JSON.

## Snapshot backup and restore

```python
rows = await graph.export_snapshot()  # TypeScript: await graph.exportSnapshot()
await other_graph.import_snapshot(rows)  # TypeScript: await otherGraph.importSnapshot(rows)
```

`export_snapshot` reads every stored row of the namespace, and
`import_snapshot` writes them back, so a restored graph answers `as_of`,
`known_at`, and passage search the way the original did. Use it for backups and
for moving a namespace to another store.

- The first row is a header, `{"kind": "snapshot", "version": 1, "namespace": ...}`.
  Then come a `node` row per stored node, with its `label` and stored `props`,
  and an `edge` row per stored edge version, with its `type`, `from_label`,
  `from_id`, `to_label`, `to_id`, and `props`. The last row is
  `{"kind": "end", "nodes": N, "edges": M}`, with the number of node and edge
  rows.
- Each row is a `SnapshotRow`: a `SnapshotHeader`, `SnapshotNode`,
  `SnapshotEdge`, or `SnapshotEnd`, in both SDKs (pydantic models in Python,
  `row.model_dump()` gives the JSON object). `import_snapshot` takes these rows
  or their JSON objects and returns a `SnapshotImport` with the `nodes` and
  `edges` it wrote.
- `import_snapshot` checks every row before it writes any. A snapshot without
  the end row, or whose end row counts other than the node and edge rows it
  holds, fails with `invalid_argument` on field `snapshot` and writes nothing,
  so a file cut off by a full disk, a stopped export, or a partial copy never
  restores as a partial graph. Each entity, relation, preference, decision,
  evidence, source version, and deletion record row is also decoded the way a
  read decodes it; a row a read would reject, such as a `created_at` that is not
  a timestamp, fails the same way and names its row, so one bad row never
  breaks listing and search for the whole namespace.
- It keeps what `export_facts` leaves out: retired relation versions, sources,
  source versions and their passages, evidence, merge records, profiles, and
  decisions, with every stored timestamp and id.
- `import_snapshot` writes the rows as stored, in one transaction, without
  extraction, merging, or schema checks. The namespace must hold no data, and
  may differ from the one in the header. Every edge row's endpoints must be
  node rows in the same snapshot, or nothing is written.
- Edge keys (`EdgeKey` nodes, Kuzu table `E`) are not exported; `import_snapshot`
  writes them again as it writes the edges.
- The namespace's write tokens (`WriteGeneration` nodes, which the seed index
  checks) are not exported either; every write stores a new one, and
  `drop_namespace` deletes them.
- The stored schema travels as a `GraphSchema` node row. A namespace that
  stores only its schema counts as empty. When the importing graph has a schema,
  passed or stored, it keeps that one and skips the snapshot's; otherwise it
  restores the snapshot's schema and uses it.

`selfgraph export snapshot FILE` writes the rows as JSONL, one row per line, to
`FILE`, or to stdout without one or for `-`. `selfgraph import snapshot FILE` restores
them into the active namespace; `-` reads stdin.

## Dropping a namespace

```python
preview = await graph.drop_namespace(dry_run=True)  # TypeScript: await graph.dropNamespace({ dry_run: true })
await graph.drop_namespace(confirm="tenant-a")  # TypeScript: await graph.dropNamespace({ confirm: "tenant-a" })
```

`drop_namespace` deletes everything the graph's namespace stores: entities,
relations with their retired versions, tombstones, sources, source versions,
passages, evidence, merge records, profiles, preferences, decisions, embeddings,
edge keys, and the stored schema. It returns a `DropNamespaceResult`:
`namespace`, `dry_run`, `nodes` (every node deleted), and the counts by kind,
`entities`, `relations` and `relation_history` (current and retired versions),
`preferences` and `preference_history`, `decisions`, `sources`,
`source_versions`, `passages`, `tombstones`, and `has_schema`, whether a stored
schema was deleted. `dry_run=True` writes nothing and returns the same counts
for what a drop would delete. `confirm`, when given, must equal the graph's
namespace, or the call fails with `invalid_argument` and field `confirm` and
nothing is deleted. Any other option fails with `unknown_key`.
Afterwards no id or name of the namespace is left in the store, `diff` lists
nothing, `namespaces` leaves it out, and `import_snapshot` accepts it as empty.
Other namespaces are untouched. `SyncSelfGraph` has the same method.

The transactional stores drop the namespace in one transaction. On the
auto-commit backends (HydraDB, Kuzu, FalkorDB) a store failure partway through
can leave part of the namespace stored; run the drop again to finish it.

The graph keeps the schema it holds, passed or stored, and stores it again on
its next write. So does any other graph still open on the namespace, such as a
running MCP server or app: its next write recreates the namespace with that
graph's schema, and `namespaces` lists it again once it holds data. A drop cannot be undone; take an `export_snapshot` first to keep
a backup. The read-only Postgres store refuses it with `read_only_store`, as it
refuses every write.

`selfgraph drop-namespace --yes` drops the active `--namespace` and prints the
result. Without `--yes` it fails and deletes nothing. `--dry-run` prints the
counts without deleting and needs no `--yes`. `--confirm NAME` passes `confirm`;
without it, when stdin is a terminal, the command asks for the namespace name
and drops only when the answer matches.

## Changes between known times

`await graph.diff(since, until=None)` returns `GraphDiff`, one list per kind of
stored change. `SyncSelfGraph` has the same method. The window is
`(since, until]` on the known-time axis, not `event_time`. `until` defaults to
now; naive times mean UTC. Both also take [relative times](inserting.md#relative-times)
read against one now, so `graph.diff("7d", "1d")` covers exactly six days.
Each write in one process is stamped at least a microsecond after the one before,
even within one clock tick, so a write made after a diff returns falls after that
diff's `until`, and passing `until` as the next `since` finds it. A write also falls
after any time read from the clock before it: in TypeScript, where `Date` keeps
only milliseconds, a write is stamped past the start of its millisecond, so a
`Date` taken just before a write and passed as `since` still lists it. When the
clock goes back more than a second, as when a test stops freezing time in the
future, writes follow the clock again instead of the latest time handed out.

| List | Holds | In the window when |
|------|-------|--------------------|
| `entities_created` | `Entity` | `created_at` |
| `relations_added` | `Relation` revision 1 | `created_at` |
| `relations_revised` | `Relation` revision 2 and later | `created_at` |
| `relations_retired` | `Relation` with `invalidated_by` | `invalidated_known_at` |
| `relations_certified` | `Relation` version | a certification's `at` |
| `relations_uncertified` | `Relation` version | a certification's `until` |
| `preferences_added` | `Preference` revision 1 | `created_at` |
| `preferences_revised` | `Preference` revision 2 and later | `created_at` |
| `preferences_retired` | `Preference` with `invalidated_by` | `invalidated_known_at` |
| `decisions_created` | `DecisionTrace` | `created_at` |
| `decisions_updated` | `DecisionTrace` | `updated_at`, when later than `created_at` |
| `entities_merged` | `MergeRecord` | `created_at` |
| `entities_unmerged` | `MergeRecord` | `reverted_at` |
| `source_versions_added` | `SourceVersion` | `created_at` |
| `entities_deleted` | `Tombstone` of an entity | `deleted_at` |
| `relations_deleted` | `Tombstone` of a relation | `deleted_at` |

A `SourceVersion` holds the stored `id`, `source_id`, `media_type`, `metadata`,
`event_time`, and `created_at` of one version of a source.

A `Tombstone` records one delete: the deleted `id`, its `kind` (`entity` or
`relation`), its `type`, the `cause` (`delete`, `prune`, or `dedupe`), and
`deleted_at`; a relation's also holds `from_entity` and `to_entity`. Every
entity delete, relation delete, prune, and `dedupe_relations` writes one per
deleted entity and relation, including the relations an entity delete takes with
it. A deleted relation is listed once, not once per version. Tombstones are kept,
so an id deleted, recreated, and deleted again has one per delete.

A relation's tombstone keeps every version the delete removed, so a diff still
lists the deleted relation's earlier adds, revisions, retirements, and
certifications in the windows that hold them, followed by the delete. This holds
for `relations.delete`, entity deletes, and prunes. `dedupe_relations` keeps no
versions of a duplicate, whose facts live on in the relation it was folded into.
So deleting a relation does not erase its text or properties: they stay on the
tombstone until [`drop_namespace`](#dropping-a-namespace) deletes the namespace.

### One entity

`entity="service:auth"` keeps only the changes that involve that entity, for
what changed about it. The id is canonicalized like `neighbors`, so
`Service:Auth` works. An id with no history, or one that was deleted, gives
empty lists rather than an error.

| List | Kept when the entity is |
|------|-------------------------|
| `entities_created`, `entities_deleted` | the entity |
| `relations_*` | `from_entity` or `to_entity` |
| `preferences_*` | `subject_entity`, `value_entity`, or `about_entity` |
| `decisions_*` | `actor_entity`, `outcome_entity`, an alternative, or an endpoint of a step |
| `entities_merged`, `entities_unmerged` | `survivor_id` or `absorbed_id` |

`source_versions_added` is empty, since a source version names no entity. The
order and `limitations` are the same as for the whole diff.

### Timeline

`diff.timeline()` returns the same changes as one list of `TimelineEvent`,
oldest first, so they read as a story. It works on any diff, with or without
`entity`, and has one event per list entry, nothing added or dropped.

```python
d = await graph.diff("2026-11-01", entity="person:ann")
for event in d.timeline():
    print(event.at, event.change, event.record.id)
```

| Field | Holds |
|-------|-------|
| `at` | the known time that put the change in the window: the field in the table above, and for certifications the first `at` or `until` inside the window |
| `change` | `entity_created`, `relation_added`, `relation_revised`, `relation_retired`, `relation_certified`, `relation_uncertified`, `preference_added`, `preference_revised`, `preference_retired`, `decision_created`, `decision_updated`, `entity_merged`, `entity_unmerged`, `source_version_added`, `entity_deleted`, or `relation_deleted` |
| `record` | the record from the matching list, unchanged |

Events are ordered by `at`, then by `change` in the order above, then id, then
revision. It is built from the diff in memory, with no new reads. TypeScript
uses `diffTimeline(diff)`.

### Pages

`limit` reads the diff in pages. A page holds up to `limit` changes (1 to 1000)
in timeline order, so no change is split across pages or repeated. The result
keeps the same lists, holding only that page's changes, and `timeline()` lists
that page's events. `next_cursor` is set while more changes follow; pass it as
`cursor`, with the same `since` and `entity`, for the next page. It is `None`
on the last page.

```python
page = await graph.diff("2026-11-01", limit=100)
while page.next_cursor is not None:
    page = await graph.diff("2026-11-01", cursor=page.next_cursor, limit=100)
```

The cursor is opaque and tied to the window and `entity`. It carries the first
page's `until`, so later pages need not repeat it; an `until` that is passed must
match. A relative `since` or `until`, such as `7d`, is read from the cursor on
later pages, so passing the same `7d` again keeps the first page's window. A cursor from another window or entity, or one that was altered, fails
with `invalid_cursor`. Without `limit` the diff is one result and `next_cursor`
is `None`. Each page reads the window again; when `until` is later than now, a
change stored between pages lands on a later page. TypeScript uses
`await graph.diff(since, until, { cursor, limit })`.

Each new relation or preference revision is listed. Reassertions count as
revisions. One record can appear in several lists: a relation created, revised,
and retired in the same window appears in all three, and a merge made and undone
in the window appears in both merge lists. Certifications are read from every
version of a relation, so a certification on a version that was later revised
still shows. A relation version certified by one verifier and then by another
in the window is in both certification lists. A decision stores only its latest
update time, so an update is listed only in the window that holds the latest one.
Relation and preference lists are sorted by id and revision, retired relations and
preferences by id and retirement time, deleted entities and relations by id and `deleted_at`, and
the others by id.

This scans the namespace's stored records, not an isolated snapshot or an audit
log. Entity edits and event time corrections are not visible. The result includes
`limitations: ["Entity edits are not visible.", "Event time corrections are not visible."]`. A deleted entity is listed only as a
tombstone, so its record cannot be recovered, and overwritten retirement history
is not kept. A delete-triggered restoration is visible as a new relation revision.
Deleted preferences and decisions are not listed.
Returned records reflect their stored values, not their historical values.
TypeScript uses `await graph.diff(since, until, { entity })`. Both SDKs return the same fields.
