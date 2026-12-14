import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterAll, expect, it, vi } from "vitest";

import { main } from "../src/cli.js";
import { DEFAULT_SETTINGS, type SelfGraph, ValidationError } from "../src/index.js";
import { callTool, close, configure } from "../src/mcp.js";
import { forEachStore, freshGraphs, SINGLE_EMPLOYER, type StoreSpec, tempKuzu, uniqueNs } from "./helpers.js";

const Q3 = { valid_from: "2024-07-01", valid_to: "2024-10-01" };

const PRE_AS_OF_PLAIN =
  "W251bGwsbnVsbCxudWxsLGZhbHNlLG51bGwsbnVsbCwib3ZlcmxhcHMiLCJyZWxhdGlvbjo3NDE2NDkwYjA3ZTQ5N2NiMGQ4NDQ5M2EiXQ==";
const PRE_AS_OF_RANGE =
  "W251bGwsbnVsbCxudWxsLGZhbHNlLCIyMDI0LTA3LTAxIiwiMjAyNC0xMC0wMSIsIm92ZXJsYXBzIiwicmVsYXRpb246YTRiNjk4OTY3ZmNlYjJjNzJjYzgxZjgzIl0=";

const hired = (person: string, company: string, when: string) => ({
  entities: [
    { name: person, type: "Person" },
    { name: company, type: "Company" },
  ],
  relations: [
    {
      from_entity: `person:${person.toLowerCase()}`,
      type: "WORKS_AT",
      to_entity: `company:${company.toLowerCase()}`,
      event_time: when,
    },
  ],
});

async function staffed(g: SelfGraph): Promise<SelfGraph> {
  await g.insert.facts(hired("Ann", "Acme", "2024-02-10"));
  await g.insert.facts(hired("Bob", "Globex", "2024-08-05"));
  await g.insert.facts(hired("Cy", "Initech", "2024-11-20"));
  return g;
}

async function starts(g: SelfGraph, window: Record<string, string>): Promise<string[]> {
  return (await g.relations.list(window)).items.map((r) => r.from_entity).sort();
}

function suite(spec: StoreSpec) {
  const open = freshGraphs(spec, "range");

  it("matches the relations valid in a range on every read", async () => {
    const g = await staffed(open({ schema: SINGLE_EMPLOYER }));
    expect(await starts(g, Q3)).toEqual(["person:ann", "person:bob"]);
    expect(await starts(g, { ...Q3, valid_mode: "starts" })).toEqual(["person:bob"]);
    expect(await starts(g, { valid_from: "2024-07-01" })).toEqual(["person:ann", "person:bob", "person:cy"]);
    expect(await starts(g, { valid_to: "2024-07-01" })).toEqual(["person:ann"]);
    const day = { valid_from: "2024-08-05", valid_to: "2024-08-06", valid_mode: "starts" };
    expect(await starts(g, day)).toEqual(["person:bob"]);
    expect(await starts(g, { valid_from: "2024-08-06", valid_to: "2024-11-20", valid_mode: "starts" })).toEqual([]);
    const hits = (await g.search("Acme Globex Initech", Q3)).hits;
    expect(hits.map((h) => h.id).sort()).toEqual(["company:acme", "company:globex"]);
    expect((await g.neighbors("company:globex", Q3)).relations.map((r) => r.from_entity)).toEqual(["person:bob"]);
    expect((await g.neighbors("company:initech", Q3)).relations).toEqual([]);
    const found = (await g.retrieve("Acme Globex Initech", { ...Q3, valid_mode: "starts" })).subgraph.relations;
    expect(found.map((r) => r.from_entity)).toEqual(["person:bob"]);
  });

  it("follows supersession and revisions", async () => {
    const g = open({ schema: SINGLE_EMPLOYER, contradiction: "supersede" });
    await g.insert.facts(hired("Ann", "Acme", "2024-01-01"));
    await g.entities.create("Globex", "Company");
    const acme = (await g.relations.list()).items[0]!;
    await g.relations.update(acme.id, { set_properties: { role: "cto" }, event_time: "2024-03-01" });
    await g.relations.create("person:ann", "WORKS_AT", "company:globex", { event_time: "2024-08-01" });
    const held = async (window: Record<string, string>) =>
      (await g.relations.list(window)).items.map((r) => [r.to_entity, r.properties.role ?? null]);
    expect((await held(Q3)).sort()).toEqual([
      ["company:acme", "cto"],
      ["company:globex", null],
    ]);
    expect(await held({ ...Q3, valid_mode: "starts" })).toEqual([["company:globex", null]]);
    expect(await held({ valid_from: "2024-01-15", valid_to: "2024-02-01" })).toEqual([["company:acme", null]]);
    expect(await held({ valid_from: "2024-02-01", valid_to: "2024-04-01" })).toEqual([["company:acme", "cto"]]);
    const revised = { valid_from: "2024-02-01", valid_to: "2024-04-01", valid_mode: "starts" };
    expect(await held(revised)).toEqual([["company:acme", "cto"]]);
    expect(await held({ valid_from: "2024-09-01" })).toEqual([["company:globex", null]]);
  });

  it("adds nothing outside a range with include_invalidated", async () => {
    const g = open({ schema: SINGLE_EMPLOYER, contradiction: "supersede" });
    await g.insert.facts(hired("Ann", "Acme", "2023-01-01"));
    await g.entities.create("Globex", "Company");
    await g.relations.create("person:ann", "WORKS_AT", "company:globex", { event_time: "2023-06-01" });
    const held = async (window: Record<string, string>) =>
      (await g.relations.list({ ...window, include_invalidated: true })).items.map((r) => r.to_entity).sort();
    expect(await held({ ...Q3, valid_mode: "starts" })).toEqual([]);
    expect(await held(Q3)).toEqual(["company:globex"]);
    expect(await held({ valid_from: "2023-03-01", valid_to: "2023-04-01" })).toEqual(["company:acme"]);
  });

  it("carries the range in a list cursor", async () => {
    const g = await staffed(open({ schema: SINGLE_EMPLOYER }));
    const first = await g.relations.list({ limit: 1, ...Q3 });
    const rest = await g.relations.list({ limit: 1, cursor: first.next_cursor!, ...Q3 });
    expect([...first.items, ...rest.items].map((r) => r.from_entity).sort()).toEqual(["person:ann", "person:bob"]);
    for (const other of [{}, { valid_from: "2025-01-01" }, { ...Q3, valid_mode: "starts" as const }]) {
      await expect(g.relations.list({ limit: 1, cursor: first.next_cursor!, ...other })).rejects.toThrow(
        "was returned for other filters",
      );
    }
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof g.relations.list>> = await g.relations.list({
        limit: 1,
        cursor,
        valid_from: "30d",
      });
      paged.push(...page.items.map((r) => r.from_entity));
      cursor = page.next_cursor;
    } while (cursor !== null);
    expect(paged.sort()).toEqual(["person:ann", "person:bob", "person:cy"]);
  });

  it("lists relations as of a time and as the graph held them", async () => {
    const g = open({ schema: SINGLE_EMPLOYER, contradiction: "supersede" });
    await g.insert.facts(hired("Ann", "Acme", "2024-01-01"));
    await g.entities.create("Globex", "Company");
    const acme = (await g.relations.list()).items[0]!;
    await g.relations.update(acme.id, { set_properties: { role: "cto" }, event_time: "2024-03-01" });
    await new Promise((r) => setTimeout(r, 10));
    const learned = new Date();
    await new Promise((r) => setTimeout(r, 10));
    await g.relations.create("person:ann", "WORKS_AT", "company:globex", { event_time: "2024-08-01" });
    const held = async (at: Record<string, string | Date>) =>
      (await g.relations.list(at)).items.map((r) => [r.to_entity, r.properties.role ?? null]);
    expect(await held({ as_of: "2023-12-01" })).toEqual([]);
    expect(await held({ as_of: "2024-02-01" })).toEqual([["company:acme", null]]);
    expect(await held({ as_of: "2024-05-01" })).toEqual([["company:acme", "cto"]]);
    expect(await held({ as_of: "2024-09-01" })).toEqual([["company:globex", null]]);
    expect(await held({ as_of: "2024-09-01", known_at: learned })).toEqual([["company:acme", "cto"]]);
    expect(await held({ known_at: learned })).toEqual([["company:acme", "cto"]]);
    await expect(g.relations.list({ as_of: "2024-08-01", ...Q3 })).rejects.toThrow(
      "pass as_of or a valid_from and valid_to range, not both",
    );
  });

  it("keeps retired relations to what known_at knew with include_invalidated", async () => {
    const g = open({ schema: SINGLE_EMPLOYER, contradiction: "supersede" });
    await g.entities.create("Ann", "Person");
    await g.entities.create("Acme", "Company");
    await g.entities.create("Globex", "Company");
    const pause = () => new Promise((r) => setTimeout(r, 10));
    await pause();
    const before = new Date();
    await pause();
    const acme = await g.relations.create("person:ann", "WORKS_AT", "company:acme", { event_time: "2024-01-01" });
    await pause();
    const learned = new Date();
    await pause();
    await g.relations.create("person:ann", "WORKS_AT", "company:globex", { event_time: "2024-08-01" });
    const held = async (at: Record<string, string | Date>) =>
      (await g.relations.list({ include_invalidated: true, ...at })).items.map((r) => [r.to_entity, r.is_current]);
    expect(await held({ known_at: "2025-01-01" })).toEqual([]);
    expect(await held({ known_at: before })).toEqual([]);
    expect(await held({ known_at: learned })).toEqual([["company:acme", true]]);
    expect((await held({})).sort()).toEqual([
      ["company:acme", false],
      ["company:globex", true],
    ]);
    expect(await g.relations.get(acme.id)).toBeNull();
  });

  it("carries as_of and known_at in a list cursor", async () => {
    const g = await staffed(open({ schema: SINGLE_EMPLOYER }));
    const first = await g.relations.list({ limit: 1, as_of: "2024-09-01" });
    const rest = await g.relations.list({ limit: 1, cursor: first.next_cursor!, as_of: "2024-09-01" });
    expect([...first.items, ...rest.items].map((r) => r.from_entity).sort()).toEqual(["person:ann", "person:bob"]);
    for (const other of [{}, { as_of: "2024-12-01" }, { as_of: "2024-09-01", known_at: "2024-09-01" }]) {
      await expect(g.relations.list({ limit: 1, cursor: first.next_cursor!, ...other })).rejects.toMatchObject({
        code: "invalid_cursor",
      });
    }
  });

  it("resumes a list cursor from before as_of", async () => {
    const g = await staffed(open({ schema: SINGLE_EMPLOYER }));
    expect((await g.relations.list({ limit: 1 })).next_cursor).toBe(PRE_AS_OF_PLAIN);
    const rest = await g.relations.list({ limit: 2, cursor: PRE_AS_OF_PLAIN });
    expect(rest.items.map((r) => r.from_entity).sort()).toEqual(["person:ann", "person:bob"]);
    const window = { valid_from: "2024-07-01", valid_to: "2024-10-01" };
    expect((await g.relations.list({ limit: 1, ...window })).next_cursor).toBe(PRE_AS_OF_RANGE);
    const ranged = await g.relations.list({ cursor: PRE_AS_OF_RANGE, ...window });
    expect(ranged.items.map((r) => r.from_entity)).toEqual(["person:bob"]);
    for (const at of [{ as_of: "2024-09-01" }, { known_at: "2024-09-01" }]) {
      await expect(g.relations.list({ limit: 1, cursor: PRE_AS_OF_PLAIN, ...at })).rejects.toMatchObject({
        code: "invalid_cursor",
      });
    }
    const timed = (await g.relations.list({ limit: 1, as_of: "2024-12-01" })).next_cursor!;
    await expect(g.relations.list({ limit: 1, cursor: timed })).rejects.toMatchObject({ code: "invalid_cursor" });
  });

  it("iterates relations as of a time across pages", async () => {
    const g = await staffed(open({ schema: SINGLE_EMPLOYER }));
    const collect = async (at: Record<string, string | Date>) => {
      const seen: string[] = [];
      for await (const r of g.relations.iterate({ limit: 1, ...at })) seen.push(r.from_entity);
      return seen.sort();
    };
    expect(await collect({ as_of: "2024-09-01" })).toEqual(["person:ann", "person:bob"]);
    expect(await collect({ as_of: "2024-03-01" })).toEqual(["person:ann"]);
    expect(await collect({ as_of: "2024-09-01", known_at: new Date() })).toEqual(["person:ann", "person:bob"]);
  });

  it("reads a range as the graph held it with known_at", async () => {
    const g = open({ schema: SINGLE_EMPLOYER, contradiction: "supersede" });
    await g.insert.facts(hired("Ann", "Acme", "2024-01-01"));
    await new Promise((r) => setTimeout(r, 10));
    const learned = new Date();
    await new Promise((r) => setTimeout(r, 10));
    await g.insert.facts(hired("Ann", "Globex", "2024-08-01"));
    const then = (await g.retrieve("Ann", { ...Q3, known_at: learned })).subgraph.relations;
    expect(then.map((r) => r.to_entity)).toEqual(["company:acme"]);
    const now = (await g.retrieve("Ann", Q3)).subgraph.relations;
    expect(now.map((r) => r.to_entity).sort()).toEqual(["company:acme", "company:globex"]);
  });

  it("matches preferences in a range and reads decisions and passages as of its end", async () => {
    const g = open({ schema: SINGLE_EMPLOYER });
    await g.insert.facts(hired("Ann", "Acme", "2024-02-01"));
    const rel = (await g.relations.list()).items[0]!;
    const pref = await g.preferences.create("person:ann", "employer", "company:acme", {
      strength: 0.5,
      event_time: "2024-02-01",
    });
    await g.preferences.update(pref.id, { strength: 0.9, event_time: "2024-08-01" });
    await g.decisions.create("Join Acme", { steps: [rel.id], actor_entity: "person:ann", event_time: "2024-09-01" });
    await g.insert.text("Ann joined Acme.", { source_id: "note", event_time: "2024-09-01" });
    const read = async (window: Record<string, string>) => {
      const result = await g.retrieve("Ann Acme joined", window);
      return [
        result.subgraph.preferences.map((p) => p.strength),
        result.subgraph.decisions.map((d) => d.title),
        result.context.split("\n").includes("SOURCE | Ann joined Acme."),
      ];
    };
    expect(await read({ valid_from: "2024-03-01", valid_to: "2024-06-01" })).toEqual([[0.5], [], false]);
    expect(await read({ valid_from: "2024-07-01", valid_to: "2024-08-15" })).toEqual([[0.9], [], false]);
    expect(await read(Q3)).toEqual([[0.9], ["Join Acme"], true]);
    expect(await read({ ...Q3, valid_mode: "starts" })).toEqual([[0.9], ["Join Acme"], true]);
    const quiet = { valid_from: "2024-03-01", valid_to: "2024-06-01", valid_mode: "starts" };
    expect(await read(quiet)).toEqual([[], [], false]);
  });

  it("checks a range on every read", async () => {
    const g = await staffed(open({ schema: SINGLE_EMPLOYER }));
    const cases: [Record<string, string>, string, string][] = [
      [{ as_of: "2024-08-01", ...Q3 }, "as_of", "pass as_of or a valid_from and valid_to range, not both"],
      [{ valid_mode: "starts" }, "valid_mode", "valid_mode starts needs valid_from or valid_to"],
      [{ valid_from: "2024-10-01", valid_to: "2024-07-01" }, "valid_to", "valid_from must be before valid_to"],
      [{ valid_from: "2024-10-01", valid_to: "2024-10-01" }, "valid_to", "valid_from must be before valid_to"],
      [{ ...Q3, valid_mode: "during" }, "valid_mode", "valid_mode must be overlaps or starts, got 'during'"],
      [{ valid_from: "soon" }, "valid_from", "invalid valid_from: 'soon' is not an ISO 8601"],
    ];
    for (const [bad, field, message] of cases) {
      for (const call of [
        () => g.search("Acme", bad),
        () => g.retrieve("Acme", bad),
        () => g.neighbors("company:acme", bad),
      ]) {
        const err = await call().catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as ValidationError).message).toContain(message);
        expect((err as ValidationError).field).toBe(field);
      }
    }
    await expect(g.relations.list({ valid_mode: "starts" })).rejects.toThrow("valid_mode starts needs");
    expect(() => g.relations.iterate({ valid_from: "2024-07-01" } as never)).toThrow(
      "unknown option 'valid_from' for relations.iterate",
    );
  });
}

await forEachStore("event-time ranges", suite);

const uri = tempKuzu("selfgraph-range-");
afterAll(close);

/**
 * Run the CLI in process against the suite's Kuzu file and parse what it prints.
 *
 * @param ns (string): the namespace.
 * @param args (string[]): the CLI arguments after the store flags.
 * @return (Promise<any>): the parsed stdout.
 */
async function cli(ns: string, args: string[]): Promise<any> {
  const chunks: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown, cb?: unknown) => {
    chunks.push(String(chunk));
    if (typeof cb === "function") cb();
    return true;
  });
  try {
    expect(await main(["--store", "kuzu", "--uri", `${uri}-cli`, "--namespace", ns, ...args])).toBe(0);
  } finally {
    write.mockRestore();
  }
  return JSON.parse(chunks.join(""));
}

it("takes a range on the CLI and MCP", async () => {
  const ns = uniqueNs("range_cli");
  for (const [person, company, when] of [
    ["Ann", "Acme", "2024-02-10"],
    ["Bob", "Globex", "2024-08-05"],
    ["Cy", "Initech", "2024-11-20"],
  ] as const) {
    const file = join(dirname(uri), `${person}.json`);
    writeFileSync(file, JSON.stringify(hired(person, company, when)));
    await cli(ns, ["insert", "facts", file]);
  }
  const window = ["--valid-from", "2024-07-01", "--valid-to", "2024-10-01"];
  const listed = (await cli(ns, ["relation", "list", ...window, "--valid-mode", "starts"])).items;
  expect(listed.map((r: { from_entity: string }) => r.from_entity)).toEqual(["person:bob"]);
  const then = (await cli(ns, ["relation", "list", "--as-of", "2024-09-01"])).items;
  expect(then.map((r: { from_entity: string }) => r.from_entity).sort()).toEqual(["person:ann", "person:bob"]);
  const hits = (await cli(ns, ["search", "Initech", "Globex", ...window])).hits;
  expect(hits.map((h: { id: string }) => h.id)).toEqual(["company:globex"]);
  const walked = (await cli(ns, ["neighbors", "company:acme", ...window])).relations;
  expect(walked.map((r: { from_entity: string }) => r.from_entity)).toEqual(["person:ann"]);
  const found = (await cli(ns, ["retrieve", "Globex", ...window, "--valid-mode", "starts"])).subgraph.relations;
  expect(found.map((r: { from_entity: string }) => r.from_entity)).toEqual(["person:bob"]);

  await configure({ ...DEFAULT_SETTINGS, store: "kuzu", uri, tools: "all", namespace: uniqueNs("range_mcp") });
  for (const fact of [hired("Ann", "Acme", "2024-02-10"), hired("Bob", "Globex", "2024-08-05")]) {
    expect((await callTool("insert_facts", { facts: fact })).isError).toBe(false);
  }
  const ok = async (name: string, args: Record<string, unknown>): Promise<any> => {
    const { result, isError } = await callTool(name, args);
    expect(isError, JSON.stringify(result)).toBe(false);
    return result;
  };
  const items = (await ok("list_relations", { ...Q3, valid_mode: "starts" })).items;
  expect(items.map((r: { from_entity: string }) => r.from_entity)).toEqual(["person:bob"]);
  const early = (await ok("list_relations", { as_of: "2024-05-01" })).items;
  expect(early.map((r: { from_entity: string }) => r.from_entity)).toEqual(["person:ann"]);
  expect((await ok("search", { query: "Acme", valid_to: "2024-02-01" })).hits).toEqual([]);
  const near = (await ok("neighbors", { entity_id: "company:globex", ...Q3 })).relations;
  expect(near.map((r: { from_entity: string }) => r.from_entity)).toEqual(["person:bob"]);
  const args = { query: "Globex Acme", ...Q3, valid_mode: "starts", include_subgraph: true };
  const subgraph = (await ok("retrieve", args)).subgraph;
  expect(subgraph.relations.map((r: { from_entity: string }) => r.from_entity)).toEqual(["person:bob"]);
  const { result, isError } = await callTool("retrieve", { query: "Acme", as_of: "2024-08-01", ...Q3 });
  expect(isError).toBe(true);
  expect(JSON.stringify(result)).toContain("pass as_of or a valid_from and valid_to range");
});
