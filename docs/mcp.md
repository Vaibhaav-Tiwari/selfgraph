# MCP

SelfGraph ships a Model Context Protocol server. It exposes the graph to an MCP
client such as Claude Desktop, Cursor, or Codex, through the same API as the
library.

| SDK | Needs |
|-----|-------|
| Python | `pip install "selfgraph[mcp]"` |
| TypeScript | the `@modelcontextprotocol/sdk` peer package |

The default store is a [local HydraDB node per project](backends.md#the-local-hydradb-node).
The server starts the node on the first tool call with HydraDB's `graph-node` or Docker from `PATH`. The first Docker start pulls the HydraDB
image (about 180 MB) and prints a note on stderr; the pull stops with `store_not_started` after 10 minutes. With `SELFGRAPH_START_LOCAL=0` (or `--no-start-local`
before `mcp`) the first tool call fails with
[`store_not_started`](errors.md#store_not_started) until you start the node with the command `check_readiness`
reports. For a store that needs nothing running, use embedded SQLite with `selfgraph --store sqlite install`
(on Node 22.13 or later for TypeScript).

## Quick setup

`selfgraph install` writes the server entry into an agent's config for you:

```bash
selfgraph install                      # every agent with a config folder in this project
selfgraph install claude cursor        # just these agents
selfgraph --store kuzu --uri ./graph.kuzu install --global
```

| Agent | Project file | User file (`--global`) |
|-------|--------------|------------------------|
| `claude` (Claude Code) | `.mcp.json` | `~/.claude.json` |
| `cursor` | `.cursor/mcp.json` | `~/.cursor/mcp.json` |
| `vscode` (VS Code, Copilot) | `.vscode/mcp.json` | none |
| `gemini` (Gemini CLI) | `.gemini/settings.json` | `~/.gemini/settings.json` |
| `windsurf` | none | `~/.codeium/windsurf/mcp_config.json` |
| `codex` | `.codex/config.toml` | `~/.codex/config.toml` |

- With no agent named, it installs for each agent whose folder (`.claude/`,
  `.cursor/`, and so on) already exists in the project, or in your home folder
  with `--global`. When the project has no agent folder, it uses the one agent
  set up in your home folder; when it finds several there, it lists them and
  stops, so name one. An agent with one scope uses it, so `windsurf` always writes
  the user file, and `vscode --global` fails.
- For `claude`, it also copies the SelfGraph skill to
  the `.claude/skills/selfgraph/` directory, or under `~/.claude/` with `--global`.
  The TypeScript command writes the TypeScript version of the skill.
  It prints a line for each skill file it writes, and `--dry-run` shows each
  one's diff. It records the hash of each file it wrote in
  `.selfgraph-install.json` in the skill folder. On a rerun, a file whose
  content no longer matches that record, or that the record does not list, is
  kept and named in a line such as
  `claude: kept .claude/skills/selfgraph/references/memory.md, edited since install; pass --force to overwrite it`.
  Pass `--force` to overwrite it with the packaged copy. A skill folder with no
  record, such as one from an older release, is overwritten like a fresh
  install. Every run that is not a dry run writes the record when it is missing
  or out of date. CRLF line endings do not count as an edit.
- For the other agents, it adds a memory block to the agent's instructions file:
  when to call `retrieve`, what to save with `insert_text`, and how to keep one
  namespace per project. The skill's `references/memory.md` and the memory block
  name only tools and arguments the entry's server serves. With the core
  profile they tell the agent to save a changed fact as a correction, since
  retiring the old one with `replace_source` needs `--tools write` or larger;
  with those profiles they name `replace_source`. Since only an LLM turns a
  summary into decisions and preferences, they tell the agent to write the facts
  itself, with an example, once a reply's `tiers.extraction` is not `llm`, and
  pass them as `facts` to `insert_text` or alone to `insert_facts`. For a read-only entry they say the server cannot save, and name
  no write tool and no `use_namespace`, which a read-only server leaves out
  unless started with `--no-pin-namespace`. The block sits between
  `<!-- >>> selfgraph memory >>> -->` markers; the rest of the file is kept as is.
  The block is found whether its lines end in LF or CRLF, and a CRLF block is
  rewritten with CRLF, so a checkout with git `autocrlf` gets no second block.
  Each marker must sit on a line of its own, and markers inside a closed markdown
  code fence are left alone. A fence that is never closed does not count. When a
  start marker has no end marker before the next start marker, or an end marker
  has no start marker, install and `--remove` stop with `invalid_argument`
  naming the file and line, and change nothing.

  | Agent | Project file | User file (`--global`) |
  |-------|--------------|------------------------|
  | `cursor` | `.cursor/rules/selfgraph.mdc` | none |
  | `vscode` | `.github/copilot-instructions.md` | none |
  | `gemini` | `GEMINI.md` | `~/.gemini/GEMINI.md` |
  | `windsurf` | none | `~/.codeium/windsurf/memories/global_rules.md` |
  | `codex` | `AGENTS.md` | `~/.codex/AGENTS.md` |

- Connection flags you pass, such as `--store`, `--uri`, `--namespace`, and
  `--schema`, go into the entry's `env` as `SELFGRAPH_*` variables, as written.
  Variables set only in your shell are not copied.
- When the entry opens the local HydraDB node (no store and no URI, or
  `hydradb` with no URI), install also writes `SELFGRAPH_START_LOCAL=1` into its
  `env`, unless the entry already sets `SELFGRAPH_START_LOCAL`, so a value such
  as `0` you wrote is kept. Moving the entry to another store drops it again.
  When you name no store and neither `graph-node` nor `docker` is on `PATH`,
  install writes `SELFGRAPH_STORE=sqlite` instead and prints one note that says
  so. To move to the node later, install Docker, then run
  `selfgraph migrate --start-local` and `selfgraph install --store hydradb`.
- A credential (`--auth`, `--llm-api-key`, or a URI with a user or password) is
  never written to a project file, since those are often committed. Pass
  `--global` to write it to your user config instead.
- Other servers and keys in the file are kept, and running it again changes
  nothing. In the Codex TOML file only the `[mcp_servers.selfgraph]` table and
  its subtables are rewritten; comments and the rest of the file stay byte for
  byte. Keys such as `cwd` and `enabled` are kept, and an `env` written inline
  (`env = { ... }`) or as dotted keys (`env.NAME = ...`) is kept and moved into
  the `[mcp_servers.selfgraph.env]` subtable. A file that does not parse is
  left alone, and the command fails before writing any file.
- `--tools PROFILE` (`core`, `write`, `admin`, or `all`) and `--read-only` go
  into the entry's `args` as the same `mcp` flags. A rerun without them keeps
  the ones the entry already has, including ones added by hand; `--tools`
  replaces the profile, and a read-only entry stays read-only until you edit
  its `args` or `--remove` it.
- `--dry-run` prints what would change. `--remove` deletes the `selfgraph` entry,
  the skill, and the memory block. It deletes a config file that held nothing
  else and an instructions file left empty. A symlinked file is never deleted;
  the emptied text is written through the link. For the skill it deletes only
  the files install wrote, leaving a symlinked skill folder alone, then
  `.claude/skills/selfgraph/` and `.claude/skills/` when they are left
  empty, and prints a line such as
  `claude: removed .claude/skills/selfgraph/` for each. Other folders, such as
  `.cursor/rules/`, `.github/` or Windsurf's `memories/`, are kept even when
  empty, since the agent or you may have made them.

The Python command writes `selfgraph mcp`, or `python -P -m selfgraph mcp` with
the current interpreter when the `selfgraph` on your path belongs to another
install (`-I` on Python 3.10). The flag keeps the working folder off the import
path, so a `selfgraph/` folder in the project the agent opens cannot run in its
place. When that Python does not have `mcp` or the package the entry's store
needs, such as `kuzu`, it fails with code `missing_package` before writing any
file, and names the command that installs them. It then opens the embedded
SQLite or Kuzu store that each planned entry resolves to, from the settings in
its `env` and its `cwd`. A store setting the entry leaves
unset comes from `SELFGRAPH_STORE`, `SELFGRAPH_URI`, `SELFGRAPH_DATABASE`, `SELFGRAPH_TENANT`, `SELFGRAPH_SUB_TENANT`, or
`SELFGRAPH_READ_ONLY` in your shell, as the server inherits them from the agent.
It reads the store once, as the [readiness](trust.md#readiness)
check does. An existing file opens read-only, so the check never changes it; a
missing one is created, as the server would create it. When a store does not
open or cannot be read, install fails with the store's own code, such as
`store_unreachable` or `store_migration_required`, writes no file, and does not
tell you to restart the agent. An empty graph passes, and so does a Kuzu file
that another process, such as the running server, holds. Server stores (Neo4j,
Memgraph, FalkorDB, HydraDB, Postgres) are not opened: they need a credential
from the agent's environment and may start later; run `selfgraph readiness` for
them. Their settings are still validated without a connection, so an unknown
store name or a file path given as a server URI fails with `invalid_setting`. An
entry whose store settings hold a `${VAR}` reference, which the agent expands
when it starts the server, that loads an `envFile`, that sets a URI with no
store, or that leaves a server URI or Postgres database to the agent's
environment, is not checked. A disabled entry (`enabled = false` in Codex, `"disabled": true` in JSON),
`--dry-run`, and `--remove` skip the check.

The TypeScript command keeps the server's packages in `~/.selfgraph/mcp`, outside
every project, and writes a command that runs that copy by absolute path:
`~/.selfgraph/mcp/node_modules/.bin/selfgraph mcp`, or on Windows the `node.exe`
that ran install with that folder's `node_modules\@hydradb\selfgraph\dist\cli.js`.
No package runner starts the server, so a `node`, `sh`, or `selfgraph` in a
project's `node_modules/.bin` never runs. Before it writes any file, install adds
to that folder whichever of these it lacks: `@hydradb/selfgraph` at its own
version, `@modelcontextprotocol/sdk` at the major version it supports, the store
package (`kuzu`, `@ladybugdb/core`, `falkordb`, or `pg`), and the LLM packages of
the model and each `llm_tasks` model set in the entry's env or `--llm-*` args. It
runs the npm beside the running Node, else the first one in an absolute `PATH`
folder, with that Node, from that folder, and with no relative or
`node_modules/.bin` folder on `PATH`. A package already there keeps its version.
When npm fails, install fails with code `missing_package`, names the
`npm install` line to run, and writes no file. `--dry-run` and `--remove` leave
the folder alone.

Over an `npx` entry, install writes this command, keeps the arguments after
`selfgraph`, such as `--store kuzu`, and drops the `npx` options and `-p`
packages. The command holds a path under your home folder (and on Windows the
path of Node), so a committed project config works only on your machine; each
teammate runs install. On Windows, run install again after moving Node. Restart or reload the agent afterwards.

## Client config

The server runs over stdio by default, or [over HTTP](#over-http). Over stdio
it serves until the client closes stdin, or until SIGINT, which closes the graph
and exits at once with status 130. The client launches it from its config:

```json
{
  "mcpServers": {
    "selfgraph": {
      "command": "selfgraph",
      "args": ["mcp"],
      "env": {
        "SELFGRAPH_STORE": "neo4j",
        "SELFGRAPH_URI": "bolt://localhost:7687",
        "SELFGRAPH_AUTH": "neo4j:password",
        "SELFGRAPH_NAMESPACE": "default"
      }
    }
  }
}
```

For TypeScript, run `selfgraph install`, which writes the command for you. To
write it by hand, run
`npm install --prefix ~/.selfgraph/mcp @hydradb/selfgraph @modelcontextprotocol/sdk@1`
and use the absolute path of `~/.selfgraph/mcp/node_modules/.bin/selfgraph` as
`"command"` with `"args": ["mcp"]` (on Windows, `node.exe` with the absolute path
of that folder's `node_modules\@hydradb\selfgraph\dist\cli.js`). Do not start
the server with `npx`: it runs a `node` or `sh` found in the `node_modules/.bin`
of the folder the agent opens. Neo4j, Memgraph, HydraDB (the default store), and
SQLite (on Node 22.13 or later) need no extra package. For embedded Kuzu add
`kuzu` to the `npm install` line, for FalkorDB `falkordb`, and for Postgres `pg`.
Installing `kuzu` downloads about 185 MB.

**Set variables in `env`.** Stdio clients start the server without your shell
environment, so `SELFGRAPH_*` variables exported in a terminal do not reach it.
The `env` block also keeps secrets out of `args`.

**Flags work too.** The [CLI connection flags](cli.md#connection-flags) work in
`args` before `mcp`, as in `["--store", "kuzu", "--uri", "graph.kuzu", "mcp"]`.

**Default store.** With no store and no URI from either, the server uses a
[local HydraDB node](backends.md#the-local-hydradb-node), not the backend your
shell points at. Each project gets its own node, folder, and token, named from
the server's working directory as [Backends](backends.md#from-settings)
describes, so agents in separate projects never share a graph.
The first tool call starts a missing node with `graph-node` or Docker; with
`"SELFGRAPH_START_LOCAL": "0"` in `env`, `check_readiness` reports the command that starts it instead. An old default SQLite graph keeps opening, and an old Kuzu one needs
[switching](backends.md#switching-from-kuzu-or-sqlite).

**Startup.** The server [validates every setting](cli.md#validation) before it
serves, as the CLI does. The backend need not be reachable until the first tool
runs. A SQLite or Kuzu file needs nothing running, and the local
HydraDB node starts on the first tool call unless `start_local` is off.

The server reports the installed SelfGraph version in its server info. The Python
server logs only warnings and errors from the MCP SDK on stderr. `build_server()` leaves
the root logger's handlers and level as it found them, so an app that embeds the server
keeps its own logging setup.

**Schema and extraction.** `--schema` checks every insert tool against a
[schema](schema.md#cli-and-mcp). The `get_schema` tool returns it
(`format: "neo4j"` for a Neo4j graph schema), so an agent can read the expected
types before it writes. `--instructions` and `--prompts` steer `insert_text`
extraction.

## Background maintenance

`selfgraph mcp --maintenance-every INTERVAL`, or `SELFGRAPH_MAINTENANCE_EVERY`
in the entry's `env`, prunes in the background while the server is up: once at
startup, then once per interval, from `1m` to `2w`. It is off by default.
`--maintenance-prune JSON`, or `SELFGRAPH_MAINTENANCE_PRUNE`, holds the
`maintenance_prune` arguments for each run as a JSON object. With no criterion,
each run prunes orphans and the history retired over 30 days ago, as
[`maintenance run`](maintenance.md#schedule) does. A run deletes only with
`"dry_run": false`, which a read-only server refuses at startup. Add
`"max_delete": N` to fail a run, with `delete_limit` and no deletes, whose plan
lists more than N entities and relations.

```bash
selfgraph mcp --maintenance-every 6h --maintenance-prune '{"retired_before": "90d", "dry_run": false}'
```

Each run prints `selfgraph mcp: prune dry_run=... entities=N relations=N retired_versions=N`
on stderr, or `selfgraph mcp: maintenance failed: <error>`, and the next run goes ahead.
The timer stops when the server shuts down, and in TypeScript it never keeps the
process alive.

## Over HTTP

`selfgraph mcp --transport http` serves the same tools over the streamable HTTP
transport each MCP SDK ships, at `http://HOST:PORT/mcp`, for clients that connect
to a URL instead of launching a command.

```bash
export SELFGRAPH_MCP_TOKEN=a-long-random-secret
selfgraph --store kuzu --uri graph.kuzu mcp --transport http --port 8765
```

| Flag | Meaning |
|------|---------|
| `--transport` | `stdio` (default) or `http`. |
| `--host` | Address to bind, default `127.0.0.1`. |
| `--port` | Port, default `8765`, from 1 to 65535. |
| `--token` | Bearer token every request must send. Default `SELFGRAPH_MCP_TOKEN`, else a random token made at startup. |
| `--allowed-host` | On a loopback host, also accept this name in `Host` and `Origin`, such as a reverse proxy's public name. Repeatable. Default `SELFGRAPH_MCP_ALLOWED_HOSTS`, a comma-separated list. |

The command serves until it gets SIGINT or SIGTERM, then closes the graph and
exits with status 130 (SIGINT) or 143 (SIGTERM).

- **Token.** Every request needs `Authorization: Bearer <token>`, compared in
  constant time, else `401`. The scheme may be in any case (`bearer` works).
  Prefer `SELFGRAPH_MCP_TOKEN` to `--token`, which other users can see in `ps`
  ([secrets](cli.md#secrets)). A token with leading or trailing whitespace or a
  control character, such as a `\r` from a file with Windows line endings,
  fails at startup with `invalid_setting` on `token`, since no HTTP client can
  send it.
- **Startup line.** The server prints one line on stderr with its URL and how
  requests authenticate:

  ```text
  selfgraph mcp: serving http://127.0.0.1:8765/mcp; every request must send the bearer token from --token or SELFGRAPH_MCP_TOKEN
  ```

- **A token is always set.** On a loopback host with neither `--token` nor
  `SELFGRAPH_MCP_TOKEN`, the server makes a random token at startup and the
  startup line prints it once:

  ```text
  selfgraph mcp: serving http://127.0.0.1:8765/mcp; no token was set, so every request must send 'Authorization: Bearer <token>'; set a fixed token with --token or SELFGRAPH_MCP_TOKEN
  ```

  The token changes on each start, so set a fixed one for a client config you
  keep.
- **Refused requests are logged.** Each `401` or `403` prints
  `selfgraph mcp: refused a request from <address> with <status>: <reason>` on
  stderr.
- **Non-loopback hosts need a token you set.** A host other than `localhost`, an address
  in `127.0.0.0/8`, or `::1`, such as `0.0.0.0`, fails at startup with
  `invalid_setting` unless a token of at least 16 characters is set. Make one
  with `openssl rand -hex 32`. Serve it behind TLS, since the token travels in a
  header.
- **DNS rebinding.** On a loopback host, a request whose `Host` header, or
  `Origin` header when present, does not name a loopback address is refused with
  `403`, so a web page cannot reach the server through a name that resolves to it.
- **Behind a reverse proxy.** A TLS proxy in front of a loopback server usually
  forwards its public `Host`, which that check refuses. Name it with
  `--allowed-host` (repeatable) or `SELFGRAPH_MCP_ALLOWED_HOSTS` instead of
  binding a non-loopback address:

  ```bash
  selfgraph --store kuzu --uri graph.kuzu mcp --transport http --allowed-host graph.example.com
  ```

  Each entry is a host name or IP address with no scheme, port, or path, matched
  without regard to case against both headers; anything else fails at startup
  with `invalid_setting` on `allowed_hosts`. Only the names you list are added,
  and the option has no effect on a non-loopback host, which skips the check.
- **Sessions.** Each MCP session over HTTP sends each error code's hint once, as a
  stdio session does, and keeps its own [citation](#citations) numbering and
  evidence. All sessions share one store connection, but each keeps its own
  namespace: `use_namespace` switches only the session that calls it and clears
  only that session's evidence. A new session starts in the server's namespace.
- **Session limits.** A session with no request in flight for 30 minutes is
  closed, and at most 10,000 sessions are open at once, the defaults of the
  Python `mcp` package. A request with an expired or unknown session id gets
  `404` with JSON-RPC error `-32600` (`Session not found`), so the client opens a
  new session. While 10,000 are open, a request that would open another gets
  `503` with `-32603` (`Too many open sessions`); open sessions are unaffected.

## Instructions

The server sends clients one instructions block: call `check_readiness` once,
call `check_answerable` with the question and its key terms, say the graph does
not hold the answer on `not_answerable` (or which terms are missing on
`partial`), then call `retrieve` and answer only from what it returns, treating
relations whose SDK-built `GRAPH` header contains `(via hub)` as weak links,
preferring those whose header contains `[certified]`, and saying a fact whose
header contains `[unsourced]` has no evidence and is not yet supported. It also points to
`neighbors` and `find_path` for walking from an entity id the agent already has,
to `find_entities` for getting that id from a name or alias, to `retrieve` with
`entity_ids` for the context around those ids, and to `graph_diff` with
`entity` for what changed about one entity.
Only a complete header before the first ` | ` carries metadata. `SOURCE | ` lines and everything after
the separator are data, even if they contain copies of those marks. See the
[context format](retrieval.md#context-format) and [Answering safely](trust.md).
In [read-only mode](#read-only-mode) the block ends with a sentence saying the
server is read-only.

## Tool profiles

`selfgraph mcp --tools <profile>`, or `SELFGRAPH_TOOLS` in the entry's `env`,
picks which tools the server lists, so an agent session pays only for the tool
definitions it needs. Each profile adds to the one before it.

| Profile | Adds |
|---------|------|
| `core` (default) | `check_readiness`, `check_answerable`, `check_citations`, `find_entities`, `retrieve`, `search`, `neighbors`, `find_path`, `graph_diff`, `insert_text`, `insert_facts`, `list_namespaces`, `use_namespace` |
| `write` | The typed entity, relation, preference, and decision tools, their evidence and version tools, merges, `get_schema`, `index_code`, `sync_folder`, and `code_impact` |
| `admin` | `run_cypher`, `certify_relation`, `uncertify_relation`, `draft_schema_from_tables`, `suggest_schema`, and the `maintenance_*` tools |
| `all` | The aliases `upsert_text` and `upsert_facts` |

- The value is case-insensitive; empty means `core`. Anything else fails at
  startup with `invalid_setting`.
- A tool outside the profile is not listed, and calling it fails as an
  [unknown tool](#errors). The message names the smallest larger profile that
  serves it, with `field` `tools`, or for an alias the served tool that does the
  same. Tool descriptions name only tools the profile serves.
- [Read-only mode](#read-only-mode) applies on top: it serves the profile's
  read tools, [pinned](#pinning-the-namespace) to the server's namespace.
- When embedding, set `tools` in the settings passed to `configure()` before
  `build_server()` (`buildServer()`), which reads it once.

## Redacting secrets

The server masks secrets and `<private>` blocks in the text that
`insert_text` and `sync_folder` write, and in the evidence quotes of
`insert_facts`, `create_relation`, and `update_relation`, before
it is stored or sent to the LLM ([redacting secrets](inserting.md#redacting-secrets)).
It is on by default. `selfgraph mcp --redact false`, or `SELFGRAPH_REDACT=false`
in the entry's `env`, turns it off, and a JSON list such as
`["\\bACME-[0-9]{6}\\b"]` adds patterns. The tools take no `redact` argument, so an
agent cannot turn it off. An insert or sync result that masked something carries
the `redacted` warning.

## Read-only mode

`selfgraph mcp --read-only`, or `SELFGRAPH_READ_ONLY=1` in the entry's `env`,
serves only the tools of the [profile](#tool-profiles) with `readOnlyHint`
([annotations](#annotations)) and [pins](#pinning-the-namespace) the server to
its namespace, so it leaves out `run_cypher` too. [Tools](#tools) gives the count. An agent can then
read the graph but not change it.

- `SELFGRAPH_READ_ONLY` takes `1`, `true`, `yes`, or `on` to turn it on, and `0`,
  `false`, `no`, `off`, or empty to leave it off, in any letter case. Anything
  else fails at startup with `invalid_setting`.
- The upsert, insert, create, update, delete, merge, certify, `index_code`, and writing
  maintenance tools are not listed. Calling one by name fails with
  [`tool_not_served`](errors.md#tool_not_served) and `field="read_only"`.
- With `--no-pin-namespace`, `run_cypher` and `use_namespace` are served too.
  `run_cypher` keeps its keyword guard, which is not a sandbox. For a hard
  guarantee, connect as a store user that can only read.
- When embedding, set `read_only` in the settings passed to `configure()` before
  `build_server()` (`buildServer()`), which reads it once.
- The server never creates a store. A Kuzu or SQLite path that does
  not exist, or a FalkorDB graph name that does not exist, makes every tool fail
  with [`database_not_found`](errors.md#database_not_found) and leaves nothing
  behind. Create the store with a server that is not read-only first.

## Tools

Both servers register the same 59 tools with `--tools all`. Read-only mode serves 28 of them.
With `--no-pin-namespace` it also serves `use_namespace` and `run_cypher`.
Arguments keep the library's names.
Optional ones are in brackets.

`list_*`, the evidence tools, and `entity_merges` also take `[limit]` (1 to 1000,
default 50) and `[cursor]`.

| Tool | Arguments |
|------|-----------|
| `check_readiness` | none ([readiness](trust.md#readiness)) |
| `check_answerable` | `question`, `[terms]`, `[as_of]`, `[known_at]`, `[depth]` ([check_answerable](trust.md#check_answerable)) |
| `get_schema` | `[format]` (`selfgraph`, `neo4j`, or `ossie`) |
| `draft_schema_from_tables` | `tables` (table metadata list), `[name]` (schema name); read-only, reads no rows and opens no connection |
| `suggest_schema` | `[extend]`, `[min_count]` (default 1), `[format]` (`selfgraph` or `neo4j`) ([suggesting a schema](schema.md#suggesting-a-schema-from-the-graph)) |
| `list_namespaces` | none ([several graphs](#several-graphs)) |
| `use_namespace` | `namespace` ([several graphs](#several-graphs)) |
| `upsert_text`, `insert_text` | `text`, `[source_id]`, `[event_time]`, `[metadata]`, `[resolver]`, `[contradiction]`, `[schema]`, `[schema_mode]`, `[instructions]`, `[prompts]`, `[replace_source]`, `[chunking]` (`tokens` or `markdown`, see [markdown chunking](inserting.md#markdown)), `[facts]` (stored with the text instead of extracting, see [facts with their text](inserting.md#facts-with-their-text)), `[restate]` (false on the last call of a version written over several calls), `[force]` (extract text the source already holds [again](inserting.md#inserting-the-same-text-again)), `[full_result]` (default false; [result size](#result-size)) |
| `upsert_facts`, `insert_facts` | `facts` (an object with `entities`, `relations`, `preferences`, `decisions`, each field typed and described in the tool schema; an endpoint is an id or `{type, name}`, see [from facts](inserting.md#from-facts)), `[source_id]`, `[event_time]`, `[resolver]`, `[contradiction]`, `[schema]`, `[schema_mode]`, `[placeholders]` ([placeholders](inserting.md#references-to-entities-not-yet-inserted)), `[full_result]` (default false; [result size](#result-size)) |
| `index_code` | `[paths]` (local directories inside the working directory or, with `--allow-remote-code`, remote git URLs, default the directory itself), `[ref]` (remote branch, tag or commit), `[languages]`, `[remove_missing]` (default true) ([indexing code](#indexing-code)) |
| `sync_folder` | `directory` (inside the working directory), `[globs]` (default `**/*.md` and `**/*.txt`), `[remove_missing]` (default false), `[resolver]`, `[contradiction]`, `[chunking]` (`tokens` or `markdown`), `[force]` (default false), `[full_result]` (default false; [result size](#result-size)) ([syncing a folder](#syncing-a-folder)) |
| `code_impact` | `entity_id` or `changes` (unified diff text, or each path's `[start, end]` line ranges, [impact of a change](code.md#impact-of-a-change)), `[direction]` (`in`, the default, or `out`), `[types]` (default `CALLS` and `CONSTRUCTS`), `[max_depth]` (default none), `[limit]` (default 500), `[as_of]`, `[known_at]`, `[at_commit]` ([reading at a commit](code.md#reading-at-a-commit)) ([impact](code.md#impact)) |
| `create_entity` | `name`, `type`, `[id]`, `[aliases]`, `[external_ids]`, `[properties]` |
| `update_entity` | `id`, `[name]`, `[type]`, `[aliases]`, `[external_ids]`, `[properties]`, `[remove_aliases]`, `[remove_properties]` |
| `list_entities` | `[type]`, `[name]`, `[placeholder]` (true for placeholders only, false for the rest) |
| `find_entities` | `[name]` or `[external_id]` (one `{system: id}` pair), `[type]`, `[fuzzy]`, `[limit]` (default 10) ([looking up entities](resolution.md#looking-up-entities)) |
| `get_entity` | `id`, `[as_of]`, `[known_at]` ([as of a point in time](retrieval.md#as-of-a-point-in-time)) |
| `delete_entity`, `entity_evidence`, `entity_merges` | `id` |
| `merge_entities` | `survivor_id`, `absorbed_id` ([merging by hand](resolution.md#merging-stored-entities-by-hand)) |
| `unmerge_entity` | `merge_id` |
| `retype_entity` | `id`, `type` ([changing one entity's type](resources.md#changing-an-entitys-type)) |
| `create_relation` | `from_entity`, `type`, `to_entity`, `[id]`, `[properties]`, `[event_time]`, `[contradiction]`, `[evidence]` |
| `update_relation` | `id`, `[set_properties]`, `[remove_properties]`, `[event_time]`, `[evidence]` |
| `correct_relation` | `id`, `event_time`, `[revision]` ([correcting a start time](resources.md#correcting-a-start-time)) |
| `list_relations` | `[from_entity]`, `[type]`, `[to_entity]`, `[include_invalidated]`, `[as_of]`, `[known_at]`, `[valid_from]`, `[valid_to]`, `[valid_mode]` ([event-time range](retrieval.md#over-a-range-of-event-time)) |
| `get_relation` | `id`, `[as_of]`, `[known_at]` |
| `delete_relation`, `relation_evidence`, `uncertify_relation` | `id` |
| `certify_relation` | `id`, `by` |
| `relation_versions`, `preference_versions` | `id`, `[newest_first]` (default true) |
| `create_preference` | `subject_entity`, `key`, `value_entity`, `[stance]`, `[id]`, `[about_entity]`, `[strength]`, `[properties]`, `[event_time]` |
| `update_preference` | `id`, `[strength]`, `[properties]`, `[remove_properties]`, `[event_time]`, `[clear]` |
| `list_preferences` | `[subject_entity]`, `[key]`, `[stance]` |
| `get_preference` | `id`, `[as_of]`, `[known_at]` |
| `delete_preference` | `id` |
| `create_decision` | `title`, `[steps]` (default `[]`), `[id]`, `[actor_entity]`, `[summary]`, `[rationale]`, `[outcome_entity]`, `[alternative_entities]`, `[status]`, `[event_time]` |
| `update_decision` | `id`, `[title]`, `[steps]`, `[actor_entity]`, `[summary]`, `[rationale]`, `[outcome_entity]`, `[alternative_entities]`, `[status]`, `[event_time]`, `[clear]` |
| `list_decisions` | `[actor_entity]`, `[status]` |
| `get_decision` | `id`, `[as_of]`, `[known_at]` |
| `delete_decision` | `id` |
| `retrieve` | `[query]` or `[entity_ids]` (one of them; see [from entity ids](retrieval.md#from-entity-ids)), `[strategy]` (`bfs`, `dfs`, or `ppr`), `[depth]`, `[k]`, `[max_nodes]`, `[budget_tokens]`, `[as_of]`, `[known_at]`, `[valid_from]`, `[valid_to]`, `[valid_mode]`, `[at_commit]` (a git commit, [reading at a commit](code.md#reading-at-a-commit)), `[seeds]`, `[skip_hubs]`, `[numbered]` ([citations](#citations)), `[rerank]`, `[include_subgraph]` (default false; [result size](#result-size)) |
| `check_citations` | `answer` ([citations](#citations)) |
| `search` | `query`, `[types]`, `[kinds]` (`entity`, `passage`), `[k]` (default 20), `[seeds]`, `[rerank]`, `[as_of]`, `[known_at]`, `[valid_from]`, `[valid_to]`, `[valid_mode]` ([search](retrieval.md#search)) |
| `neighbors` | `entity_id`, `[depth]` (1 to 4, default 1), `[direction]` (`out`, `in`, or `both`), `[types]`, `[limit]` (default 100), `[as_of]`, `[known_at]`, `[valid_from]`, `[valid_to]`, `[valid_mode]`, `[at_commit]` ([navigating](retrieval.md#navigating-the-graph)) |
| `find_path` | `from_id`, `to_id`, `[max_depth]` (1 to 4, default 4), `[direction]` (default `both`), `[types]`, `[as_of]`, `[known_at]` |
| `graph_diff` | `since`, `[until]`, `[entity]`, `[timeline]`, `[limit]` (1 to 1000, default 50), `[cursor]` ([changes between known times](#changes-between-known-times)) |
| `run_cypher` | `query`, `[params]` |
| `maintenance_decay` | `[half_life_days]`, `[now]`, `[dry_run]` |
| `maintenance_prune` | `[min_relevance]`, `[older_than]`, `[types]`, `[relation_types]`, `[orphaned]`, `[retired_before]`, `[include_certified]`, `[max_delete]`, `[dry_run]` |
| `maintenance_dedupe_relations` | `[dry_run]` |
| `maintenance_migrate_attributes` | `type`, `action` (`rename`, `drop`, or `default`), `[from_key]`, `[to_key]`, `[key]`, `[value]`, `[dry_run]` ([property migrations](maintenance.md#migrate_attributes)) |
| `maintenance_rename_type` | `old`, `new`, `[kind]` (`entity` or `relation`), `[dry_run]` ([renaming a type](maintenance.md#rename_type)) |
| `maintenance_duplicate_entities` | `[type]`, `[threshold]` (default 0.92), `[limit]` (default 100), `[max_comparisons]` (default 1,000,000; `null` for no bound; past it the call fails with `scan_too_large`) ([finding duplicates](maintenance.md#duplicate_entities)) |

### Result size

A tool result goes into the agent's context, so the tools that can return
the most data return a bounded result by default.

- Every result, errors included, is sent as compact JSON (no indentation or
  spaces) without null, empty list, and empty object fields, in the text
  content and the structured content alike. A missing field reads as null or
  empty: a last page has no `next_cursor`, and an empty `list_entities` page
  is `{}`. List items are kept as they are, so a `relation_versions` entry
  keeps its position. `run_cypher` rows are query data and are sent as they
  are, so `RETURN null AS x` still gives `{"x": null}`.

- `retrieve` returns `reason`, `query`, `strategy`, `seeds` as `{id, score}`,
  `context`, `tiers`, `hubs`, `conflicts` (see
  [conflicting facts](retrieval.md#conflicting-facts)), and `evidence` when
  `numbered` is true. Its size
  follows `budget_tokens`, plus about 25 tokens for each seed (set by `k`).
  `include_subgraph: true` returns the full SDK result: `subgraph` (every
  collected record), each seed's `entity`, and `context_records`. That result
  is bounded by `max_nodes`, not by `budget_tokens`, and can be tens of
  thousands of tokens on a graph of a few thousand entities.
- `graph_diff` returns one page of 50 changes by default, with `next_cursor`
  set while more follow. A null `limit` also gives a page of 50.
- `insert_facts`, `insert_text`, `upsert_facts`, and `upsert_text` return ids
  and counts: `entities`, `relations`, `preferences`, `decisions`, and `merges`
  list the ids of their first 50 records, and `source_diff`'s `kept`, `added`,
  and `retired` their first 50 ids. `warnings` holds the first warning of each
  code, then the earliest others, up to 50. `counts` gives the full length of
  each list (`counts.source_diff` for `source_diff`), and `truncated` is true
  when a list was cut. `status` and `outcomes` are kept as the
  [insert result](inserting.md) gives them. `sync_folder` returns each source's insert result the
  same way, cuts each source's `source_diff` to its first 50 ids with their
  full lengths in the source's `counts.source_diff`, keeps the first warnings
  as above with their full number in `counts.warnings`, and sets `truncated`
  when any list was cut. To read the written records, read the graph (for example
  `get_entity` or `graph_diff`), or pass `full_result: true` to get the full
  SDK result without `counts` and `truncated`. A full result for a batch of
  about 2,000 entities is over 2 MB, more than the 1 MiB that the MCP Python
  client accepts over HTTP.

The SDK and the CLI still return the full result, except `selfgraph sync`,
which bounds each insert result as `sync_folder` does unless `--full-result`
is given.

### Citations

`retrieve` with `numbered: true` numbers the context records and lists them in
`evidence` ([citing the context](retrieval.md#citing-the-context)). Within one
server session the numbers continue: a second numbered `retrieve` starts after the
last number the first returned, so every number names one record. Numbered
`retrieve` calls a client sends in parallel run one at a time, so they still
get distinct numbers.
`check_citations` checks an answer against all the evidence numbered
`retrieve` calls returned in the session. Each client session, over stdio or
[HTTP](#over-http), keeps its own. `use_namespace` and `configure()` clear it.
With no numbered evidence in the session, `check_citations` fails with
`invalid_argument` and no `field`.

### Annotations

| Annotation | Tools |
|------------|-------|
| `readOnlyHint` | `check_*`, `get_*`, `list_*`, `*_versions`, `entity_evidence`, `relation_evidence`, `entity_merges`, `find_entities`, `maintenance_duplicate_entities`, `draft_schema_from_tables`, `suggest_schema`, `retrieve`, `search`, `neighbors`, `find_path`, `code_impact`, `graph_diff`, `run_cypher` |
| `destructiveHint` | Set on every other tool. True on `delete_*`, `maintenance_prune`, `maintenance_dedupe_relations`, `maintenance_rename_type`, and `maintenance_migrate_attributes`, and on `insert_text` and `upsert_text` from the `write` profile up, where `replace_source` can retire facts. |
| `idempotentHint` | Set on every other tool. True on `delete_*`, `maintenance_prune`, `maintenance_dedupe_relations`, `maintenance_rename_type`, `maintenance_migrate_attributes`, `upsert_facts`, `insert_facts`, `index_code`, `sync_folder`, `certify_relation`, `uncertify_relation`, and `use_namespace`. |

### Argument rules

**Types.**

- Time arguments (`event_time`, `as_of`, `known_at`, `valid_from`, `valid_to`, `since`, `until`, `now`, `older_than`) are ISO 8601
  text or a [relative time](inserting.md#relative-times) such as `7d`, read as the
  [CLI time flags](cli.md#arguments) are.
- Boolean arguments (`dry_run`, `include_invalidated`, `newest_first`) accept only
  JSON `true` or `false`.
- Number arguments (`limit`, `depth`, `k`, `max_nodes`, `budget_tokens`,
  `strength`, `half_life_days`, `min_relevance`) accept only JSON numbers, not
  text or booleans. A whole number such as `2.0` passes where an integer is
  expected.
- `create_decision`'s `steps` must be a list when given; `null` is rejected.
- `status` accepts only `active`, `completed`, or `reversed`. `stance` accepts only
  `preference` or `disinterest`.
- A relation, preference, or decision id needs its `relation:`, `preference:`,
  or `decision:` prefix.

**Table metadata.** `draft_schema_from_tables` takes `tables`, a list of mappings
with `name`, optional `description`, and `columns`. Each column has `name` and
optional `type`, `nullable`, `description`, and `references` (a table name).
Optional `name` names the returned SelfGraph schema mapping. It uses
`Schema.from_tables` (`fromTables`), reads no rows, opens no connection, and
changes no namespace or store. Review the draft before using it.

**Per-call overrides.** These override the server's setting for one call, as in
the library:

- `resolver` overrides `--resolver` ([entity resolution](resolution.md)).
- `contradiction` overrides `--contradiction`
  ([contradictions](schema.md#contradictions)).
- `schema` and `schema_mode` override `--schema` and `--schema-mode`. Below
  the `admin` [profile](#tool-profiles), `schema_mode` cannot be looser than
  the server's and `schema` is refused when the server has one; both fail with
  [`profile_required`](errors.md#profile_required).
- Below the `admin` profile, a relation in `insert_text` or `insert_facts`
  `facts` cannot list `certifications`, and `insert_text`'s `replace_source`
  needs the `write` profile or larger. Both fail with `profile_required`.
- `insert_text`'s `instructions` and `prompts` override the server's extraction
  settings.

**Evidence.** `evidence` on `create_relation` and `update_relation` is a list of
`{source_id, chunk_id?, quote?, start_offset?, end_offset?, confidence?}` records.
`update_relation` adds them to the existing evidence.

**Updates** follow the [library rules](resources.md#clearing-fields). An omitted
field keeps its value. In `update_decision`, an explicit `null` also keeps it;
name the field in `clear` to remove it. `[]` empties `steps` or
`alternative_entities`. `update_relation` ignores an
absent `remove_properties` key.

**Reads.**

- A `get_*` tool returns `null` for a missing id, as text and as the structured
  `result`. `get_relation` on a [retired relation](resources.md#relations) fails
  instead.
- `get_entity`, `get_relation`, `get_preference`, `get_decision`, and `get_schema`
  always put the object in the structured `result`, found or not
  (`{"result": {...}}` or `{"result": null}`), in both SDKs. The text content is the
  bare object or `null`. Inside the object, null and empty fields are left out
  ([result size](#result-size)).
- `relation_versions` and `preference_versions` return the list as one JSON text
  content and as the structured `result`.

**Maintenance.** The maintenance tools write only with `dry_run: false`. A
dry-run plan has no `deleted` block. `maintenance_duplicate_entities` never
writes.

### `run_cypher`

`run_cypher` runs one read statement. It must begin with `MATCH`,
`OPTIONAL MATCH`, `WITH`, `UNWIND`, `RETURN`, `EXPLAIN`, or `PROFILE`.

A keyword guard, not a sandbox, rejects:

- any write, schema, transaction, or admin clause, including `INSERT`;
- any `SHOW` statement, since `SHOW TRANSACTIONS`, `SHOW SETTINGS`, and the like
  return other clients' queries and parameters, users, and server settings;
- a write keyword used as a bare alias or variable name (backtick-quote it);
- any `\u` escape, since Neo4j decodes those before parsing (pass such text as a
  parameter).

It is not scoped to the namespace, so filter on the `ns` property. A
[pinned](#pinning-the-namespace) server does not serve it. Every `$name`
the query references must be in `params`, else it fails with
`missing parameter $name`. Unused params are dropped. Results look as described
in [Raw Cypher](backends.md#raw-cypher). A query that returns no rows, or that
the backend rejects, comes with [notes](trust.md#cypher-notes) in `warnings` or
in the error.

## Several graphs

A namespace is a separate graph in one store. The server starts in the namespace
from `--namespace` or `SELFGRAPH_NAMESPACE`, and an agent can see and switch
graphs without a restart.

- `list_namespaces` returns `active`, the namespace the tools read and write, and
  `namespaces`: each namespace in the store that holds entities, sources, or
  decisions, in name order, with its `entities` and current `relations` counts.
  An empty namespace is not listed.
- `use_namespace` switches every other tool to `namespace` for the rest of the
  session, including after `close()` reopens the graph. `configure()` resets it.
  It returns `namespace`, `previous`, `entities`, `relations`, and `empty`.
- A namespace with nothing stored is allowed, which is how a new graph starts.
  The result then has `empty: true`.
- The name is checked as `--namespace` is: not empty, no control characters, and
  no leading or trailing whitespace.
- The switch reuses the open store connection, so it works on an embedded Kuzu
  file, which only one process can open at a time.
- The other tools take no `namespace` argument. Switch first, then call them.
  `run_cypher` still sees every namespace.

### Pinning the namespace

`selfgraph mcp --pin-namespace`, or `SELFGRAPH_PIN_NAMESPACE=1` in the entry's
`env`, keeps every session in the server's starting namespace, for a server
shared by a team that should see one graph only.

- `list_namespaces` lists only that namespace.
- `use_namespace` and `run_cypher`, which reads every namespace, are not served.
  Calling one fails with [`tool_not_served`](errors.md#tool_not_served) and
  `field="pin_namespace"`.
- [Read-only mode](#read-only-mode) pins by default. `--no-pin-namespace`, or
  `SELFGRAPH_PIN_NAMESPACE=0`, turns it off.
- The variable takes the same words as `SELFGRAPH_READ_ONLY`; empty follows
  read-only mode. Anything else fails at startup with `invalid_setting`.
- When embedding, set `pin_namespace` in the settings passed to `configure()`
  before `build_server()` (`buildServer()`), which reads it once.

## Indexing code

`index_code` runs [`graph.code.index`](code.md) on directories inside the
server's working directory or, when the server opts in, [remote git URLs](code.md#remote-repositories).
Start the server in the project directory. `ref` selects a branch, tag or commit for
remote roots. Each URL is fetched at depth 1 into a fresh temporary checkout
and cleaned up after indexing, including failures. Local containment checks
remain in force for local paths; only URL roots fetch. Table mappings and exact
model access edges use the same [code conventions](code.md#table-mappings).

- Remote roots are off by default, because git fetches them as the server's
  user, with its network position and SSH keys. Start the server with
  `selfgraph mcp --allow-remote-code`, or set `SELFGRAPH_ALLOW_REMOTE_CODE=1` in
  the entry's `env`, to allow them. `selfgraph install` does not set it; add the
  variable to the entry by hand. The variable takes the same words as
  `SELFGRAPH_READ_ONLY`. Without it, an `http://`, `https://`, `ssh://`, or
  `git://` URL or an SSH path such as `git@example.test:team/app.git` fails with
  [`remote_code_disabled`](errors.md#remote_code_disabled) and `field="paths"`
  before git runs. `file:` URLs inside the working directory stay allowed. When
  embedding, set `allow_remote_code` in the settings passed to `configure()`.
- File URLs and local repository URL forms are decoded, resolved and checked
  against the server's working directory before any clone or temporary checkout.
  Sources outside it, including symbolic links that escape it and a git
  directory or `.git/commondir` that points outside it, fail with
  `invalid_argument` and `field="roots"`. The check applies to the original source;
  checking the temporary checkout cannot establish containment. HTTP, HTTPS, SSH
  and git network URLs remain exempt from local containment.
- `paths` are resolved against the working directory after following links. A
  path that leads outside it, such as `..` or an absolute path elsewhere, fails
  with `invalid_argument`.
- When the working directory is the home directory or the filesystem root, every
  call fails with `invalid_argument`, so a server started there cannot read a
  whole disk.
- Unchanged files cost no write ([incremental runs](code.md#incremental-runs)).
- It returns `roots`, `counts` by status, `changed` (each file that was added,
  updated, or removed, with its entity and relation counts), `skipped`,
  `notices`, `ignored`, and `warnings`, instead of every file.

`code_impact` then takes an id from the indexed graph, such as
`function:src/db.py:connect`, and lists every caller that reaches it, or with
`direction` `out` everything it calls ([impact](code.md#impact)). With
`changes`, a diff or line ranges, instead of `entity_id`, it starts from every
declaration the change touches.

## Syncing a folder

`sync_folder` runs the same sync as [`selfgraph sync DIR`](cli.md#sync), once,
on a directory inside the server's working directory. Its arguments are the
command's flags except `--watch`: `globs` for `--glob`, and `remove_missing`,
`resolver`, `contradiction`, `chunking`, and `force`, plus `full_result`.

- `directory` is checked like an `index_code` path: one that leads outside the
  working directory, or a server started in the home directory or the
  filesystem root, fails with `invalid_argument`. One that is not a directory
  fails with `invalid_argument` on the `directory` field.
- Hidden directories and what a `.gitignore` or `.selfgraphignore` file in the
  folder excludes are skipped, as with the CLI, so gitignored notes never reach
  the LLM. In a git repository the ignore files above the folder up to the
  repository root, `.git/info/exclude`, and the global excludes file apply too.
  A `directory` that is itself ignored, or whose files the rules all exclude,
  syncs nothing and retires nothing, even with `remove_missing`, and warns
  `source_skipped`.
- A linked file inside the folder is followed only when it leads inside the
  working directory. One that leads outside it is skipped with a
  [`source_skipped`](errors.md#source_skipped) warning and is never read.
- The file is opened once, checked through its descriptor, and read through that
  same descriptor. Linux uses `/proc/self/fd`, macOS uses `F_GETPATH`, and Windows
  uses `GetFinalPathNameByHandleW`. Windows short-name aliases are expanded
  before the allowed root is captured. A failed descriptor check skips the file.
- TypeScript sandboxed reads on macOS and Windows need the optional `koffi`
  package (`npm install koffi`). `selfgraph install` includes it in agent setup
  on those platforms. Python uses only its standard library.
- It returns the sync result the CLI prints: `sources`, each with its
  `status`, and `warnings`. Unless `full_result` is true
  ([result size](#result-size)), each source's insert `result` holds ids and
  counts as `insert_text`'s does, each source's `source_diff` keeps the first 50
  ids of each list with the full lengths in `counts.source_diff`, and
  `warnings` keeps the first of each code and the earliest others up to 50.
  Every `source_failed` warning is kept, since it is a failed source's only
  reason. The top-level `counts.warnings` is the number of warnings before the
  cut, and `truncated` is true when any list was cut.
- Each file's source id is the directory's name and its path inside it, such
  as `notes/a.md`, as with the CLI.
- `remove_missing` retires only the sources an earlier sync of a directory with
  the same name wrote for files no longer on disk, whatever `globs` matches, and
  nothing when a subdirectory could not be read or when that name was last
  synced from another directory that still exists (a `folder_conflict` warning),
  so the tool is marked idempotent and not destructive, like
  `index_code`: nothing is deleted and syncing a file again adds it back.

## Embedding

The tools share one graph that opens on the first call. `close()` closes it so the
process can exit, and the next call reopens it.

| Python (`selfgraph.mcp.server`) | TypeScript (`@hydradb/selfgraph/mcp`) |
|---------------------------------|---------------------------------------|
| `await configure(settings=None)`: sets the backend from `GraphSettings`, or the environment, and closes any open graph; its `read_only` decides the tools the next `build_server()` registers | `await configure(settings?)` |
| `build_server()`: returns the server | `await buildServer()` |
| `run_stdio(settings=None, *, maintenance_every=None, maintenance_prune=None)`: configures and serves over stdio, with [background maintenance](#background-maintenance) when `maintenance_every` or `SELFGRAPH_MAINTENANCE_EVERY` is set | `await runStdio(settings?, { maintenanceEvery?, maintenancePrune? })` |
| `run_http(settings=None, *, host="127.0.0.1", port=8765, token=None, allowed_hosts=None, maintenance_every=None, maintenance_prune=None)`: configures and serves [over HTTP](#over-http) until interrupted; `token=None` reads `SELFGRAPH_MCP_TOKEN`, else makes and prints one; `allowed_hosts=None` reads `SELFGRAPH_MCP_ALLOWED_HOSTS` | `await runHttp(settings?, { host?, port?, token?, allowedHosts?, maintenanceEvery?, maintenancePrune? })`: resolves once listening to `{ url, close() }` |
| `await close()` | `await close()` |
| `TOOLS`: the tool functions | `TOOLS`, plus `callTool(tool, args, hinted?)`, which runs one tool without a server and resolves to `{ result, isError }`; pass the same `hinted` set across calls to send each code's hint once, as a server session does |

Printing or logging a Python `GraphSettings` shows `llm_api_key` and the `auth` password as
`**********` and the user and password in `uri` and `llm_base_url`, and a `password=` query
parameter, as `***`; the fields keep
the real values.

## Errors

A failing tool returns an MCP error result with the error flag set. Its
structured content is the error with its [code](errors.md#codes) and the tool
that failed, and its text is the same object as JSON:

```json
{
  "error": "Entity 'person:ad' does not exist in namespace 'default'; did you mean 'person:ada'?",
  "error_type": "NotFoundError",
  "code": "not_found",
  "hint": "The object does not exist in the namespace the message names. Check the id and the namespace, and use the `did you mean` suggestion when there is one. Do not create a placeholder object just to make the call pass.",
  "retryable": false,
  "docs": "https://github.com/hydra-db/selfgraph/blob/v<version>/docs/errors.md#not_found",
  "agent_guide": "/path/to/site-packages/selfgraph/errors.md#not_found",
  "tool": "update_entity"
}
```

An error about one argument or key also carries `field`, such as
`"field": "limit"`. The `hint`, `docs`, and `agent_guide` fields come with the
first error of each code in a session, and are left out after that, so a
repeated failure costs fewer tokens. Each client session, over stdio or
[HTTP](#over-http), has its own, and so does each server built with
`build_server()` (`buildServer()` in TypeScript), so two servers in one process
do not share it; `configure` changes the backend and keeps the session.

A result with warnings, such as an insert, carries `warning_hints`, the hint
of each [warning code](errors.md#warning-codes) the session has not seen yet.
Each warning in `warnings` keeps its code every time; only the hint is sent once.
The wording follows the served profile. Under `core`, `contradiction`,
`preference_value_changed`, `entity_merged`, `duplicate_name`, and
`merge_self_loop` name `--tools write` instead of an argument or tool only a
larger profile serves. Other hints avoid CLI and SDK names: `basic_extraction`,
`ner_extraction`, `caseless_script`, and `prompts_ignored` point at the `facts`
argument of `insert_text` rather than an LLM, because an agent cannot configure
the server's LLM, and `redacted` points at `--redact false` for the user, since
the tools take no `redact` argument. `duplicate_name` and `merge_self_loop`
name `merge_entities` and `unmerge_entity` for larger profiles, and the sync
hints name `globs` and `remove_missing` rather than CLI flags.

An error that is not a SelfGraph error has `error_type` `InternalError` and no
code.

- Arguments that do not match a tool's schema fail as the result above, a
  `ValidationError` with code `invalid_argument` (`unknown_key` for an unknown
  argument), `field`, and one `path: message` line per problem
  (`invalid arguments: format: expected 'selfgraph', 'neo4j' or 'ossie'`). Python and TypeScript give the
  same text and `field` for the same bad argument: a count below its minimum reads
  `invalid arguments: budget_tokens: must be >= 1`, and a number in a message has no
  `.0` when it is whole (`evidence confidence must be between 0 and 1, got 2`).
- Each tool's input schema carries the bounds and choices the call checks, so an
  agent sees them before calling: a page `limit` is 1 to 1000, `depth` and
  `max_depth` of `neighbors` and `find_path` are 1 to 4, `strategy`, `seeds`,
  `rerank`, `context_format`, `direction`, `kind`, and `action` list their values,
  and `strength`, `min_relevance`, and `threshold` are between 0 and 1. A value
  outside them fails before the call runs (`invalid arguments: limit: must be <= 1000`).
- An unknown argument names the closest one, and lists the tool's arguments when
  there are at most eight.
- An unknown tool name fails as the result above, a `ValidationError` with code
  `invalid_argument` (`unknown tool 'list_entitys'`).
- Over stdio, the Python server answers a request whose JSON holds an unpaired
  surrogate escape, such as `"\ud800"`, with a JSON-RPC error for its id: code
  `-32602`, message `request cannot contain unpaired surrogate characters`, and the
  error object above, code `invalid_argument`, as `data`. The server keeps serving.
  The TypeScript server reads the request and the tool rejects the value.
- Hints and the `maintenance_prune` note name the server's flags, as in the CLI
  ([errors](errors.md#messages)), and name a tool where the library names a call
  that has one: `call retype_entity to change its type`, or
  `call maintenance_decay with dry_run false first`.

## Changes between known times

`graph_diff(since, until=None, entity=None, timeline=False, limit=50, cursor=None)` is a read-only tool. Pass ISO 8601 timestamps or relative
times such as `7d` for the `(since, until]` known-time window. It returns the same lists as
`graph.diff`: created entities; added, revised, retired, certified, and
uncertified relations; added and revised preferences; created and updated
decisions; merges and unmerges; added source versions; and deleted entities and
relations. `until` defaults to now. It scans stored records, not a full audit
log. Entity edits and event time corrections are not visible; `limitations` includes those notes. `entity` keeps only the changes
that involve that entity id ([one entity](retrieval.md#one-entity)).
`timeline: true` returns `since`, `until`, `events`, `limitations` and
`next_cursor` instead of the lists, each event `{at, change, record}`, oldest
first ([timeline](retrieval.md#timeline)). Each call returns one page of up to
`limit` (default 50) changes in timeline order, with `next_cursor` set while more follow;
pass it back as `cursor`, with the same `since` and `entity`, for the next page;
a relative `since` such as `7d` is read from the cursor.
A cursor from another window or entity fails with `invalid_cursor`
([pages](retrieval.md#pages)).
See [diff semantics and limits](retrieval.md#changes-between-known-times).


`SELFGRAPH_LLM_API_KEY_ENV` names an environment variable containing the LLM key.
The MCP runtime resolves it at startup, so a committed server entry can reference a key
without storing its value. An unset, empty or blank variable fails with `llm_auth_failed`, naming it. `selfgraph llm enable provider/model --api-key-env MY_KEY`
adds this reference while keeping the existing store and URI.
