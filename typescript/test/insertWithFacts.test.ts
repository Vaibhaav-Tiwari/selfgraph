import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { main } from "../src/cli.js";
import { type FactsInput, type SelfGraph, ValidationError } from "../src/index.js";
import { callTool, close, configure } from "../src/mcp.js";
import { DEFAULT_SETTINGS } from "../src/runtime.js";
import { forEachStore, freshGraphs, tempDir, tempKuzu } from "./helpers.js";

const NAMES = ["Ann", "Bob", "Cy", "Dee", "Eve", "Fay"];
const STAFF = NAMES.map((n) => `${n} works at Acme.`).join(" ");
const STAFF_FACTS = {
  entities: [{ type: "Company", name: "Acme" }, ...NAMES.map((n) => ({ type: "Person", name: n }))],
  relations: NAMES.map((n) => ({
    from_entity: `person:${n.toLowerCase()}`,
    type: "WORKS_AT",
    to_entity: "company:acme",
    evidence: [{ quote: `${n} works at Acme.` }],
  })),
};

const TEXT = "Ann Lee leads the Payments team at Acme. In March, Bob Diaz joined Payments.";
const QUOTE = "Ann Lee leads the Payments team";
const FACTS: FactsInput = {
  entities: [
    { type: "Person", name: "Ann Lee" },
    { type: "Team", name: "Payments" },
  ],
  relations: [
    { from_entity: "person:ann-lee", type: "LEADS", to_entity: "team:payments", evidence: [{ quote: QUOTE }] },
  ],
};

const NUL_QUOTE_MESSAGE = "evidence quote cannot contain NUL or unpaired surrogate characters";

const MEMORY: FactsInput = {
  entities: [
    { type: "Person", name: "Ann Lee" },
    { type: "Tool", name: "Stripe" },
    { type: "Tool", name: "Adyen" },
    { type: "Practice", name: "Mocks" },
  ],
  preferences: [
    { subject_entity: "person:ann-lee", key: "practice", value_entity: "practice:mocks", stance: "disinterest" },
  ],
  decisions: [{ title: "Use Stripe", outcome_entity: "tool:stripe", status: "active" }],
};
const ADYEN: FactsInput = {
  entities: [{ type: "Tool", name: "Adyen" }],
  decisions: [{ title: "Use Adyen", outcome_entity: "tool:adyen", status: "active" }],
};

/** List a relation's evidence as tuples. @param g (SelfGraph): the graph. @param id (string): the relation id. @return (Promise<Array<Array<string | null>>>): source id, version, and quote per record. */
async function evidenceOf(g: SelfGraph, id: string): Promise<Array<Array<string | null>>> {
  return (await g.relations.evidence(id)).items.map((ev) => [ev.source_id, ev.source_version, ev.quote ?? null]);
}

/**
 * Write one version of the staff source in three calls, replace_source on the last.
 * @param g (SelfGraph): the graph.
 * @param restate (boolean | null): the last call's restate.
 * @return (InsertResult): the last call's result.
 */
const writeInCalls = async (g: SelfGraph, restate: boolean | null) => {
  const chunks = [STAFF_FACTS.relations.slice(0, 2), STAFF_FACTS.relations.slice(2, 4), STAFF_FACTS.relations.slice(4)];
  let last = null;
  for (const [i, chunk] of chunks.entries()) {
    const end = i === chunks.length - 1;
    last = await g.insert.text(STAFF, {
      source_id: "staff",
      replace_source: end,
      restate: end ? restate : null,
      facts: { entities: i === 0 ? STAFF_FACTS.entities : [], relations: chunk } as FactsInput,
    });
  }
  return last!;
};

/**
 * Write v1 (6 relations, one call), then v2 with Fay dropped in three calls.
 * @param g (SelfGraph): the graph.
 * @param firstCall (boolean): replace_source on the first call (the #1709 workaround) instead of restate false on the last.
 * @return (object): v1's relation ids by name, and the current count and retired ids after each v2 call.
 */
const writeV2 = async (g: SelfGraph, firstCall: boolean) => {
  const first = await g.insert.text(STAFF, { source_id: "staff", facts: STAFF_FACTS as FactsInput });
  const ids: Record<string, string> = Object.fromEntries(
    first.relations.map((r) => [r.from_entity.split(":")[1]!, r.id]),
  );
  const kept = STAFF_FACTS.relations.slice(0, 5);
  const counts: number[] = [];
  const retired: string[][] = [];
  for (const [i, chunk] of [kept.slice(0, 2), kept.slice(2, 4), kept.slice(4)].entries()) {
    const last = i === 2;
    const res = await g.insert.text(`${STAFF} Staff list as of 2026.`, {
      source_id: "staff",
      replace_source: firstCall ? i === 0 : last,
      restate: firstCall || !last ? null : false,
      facts: { entities: i === 0 ? STAFF_FACTS.entities : [], relations: chunk } as FactsInput,
    });
    counts.push((await g.neighbors("company:acme", { direction: "in" })).relations.length);
    retired.push(res.source_diff?.retired ?? []);
  }
  return { ids, counts, retired };
};

await forEachStore("insert.text with facts", (spec) => {
  const open = freshGraphs(spec, "withfacts");

  it("keeps text without a source_id as a source under its digest", async () => {
    const g = open();
    const text = "Priya Shah leads the payments team at Acme.";
    const first = await g.insert.text(text);
    expect(first.source_id).toBe("text:3025acfb3ad7c4261025cb9e");
    expect((await g.retrieve("who leads payments")).context.split("\n")[0]).toBe(`SOURCE | ${text}`);
    const again = await g.insert.text(text);
    expect([again.source_id, again.source_version, again.status]).toEqual([
      first.source_id,
      first.source_version,
      "unchanged",
    ]);
  });

  it("stores the source without extracting", async () => {
    const g = open();
    const result = await g.insert.text(TEXT, { source_id: "doc1", facts: FACTS });
    expect(result.entities.map((entity) => entity.type).sort()).toEqual(["Person", "Team"]);
    expect(result.relations.map((relation) => relation.type)).toEqual(["LEADS"]);
    expect(Object.keys(result.tiers)).not.toContain("extraction");
    expect(await evidenceOf(g, result.relations[0]!.id)).toEqual([["doc1", result.source_version, QUOTE]]);
    const retrieved = await g.retrieve("who leads payments", { numbered: true });
    expect(retrieved.context.split("\n")[0]).toBe(`SOURCE #1 | ${TEXT}`);
    expect(retrieved.evidence![0]!.kind).toBe("passage");
  });

  it("gives evidence the call's source_id unless it names one", async () => {
    const g = open();
    const evidence = [
      { quote: QUOTE, source_id: undefined },
      { source_id: "other", quote: QUOTE },
    ];
    const facts = { ...FACTS, relations: [{ ...FACTS.relations![0]!, evidence }] } as FactsInput;
    const result = await g.insert.facts(facts, { source_id: "doc2" });
    expect((await evidenceOf(g, result.relations[0]!.id)).sort()).toEqual([
      ["doc2", result.source_version, QUOTE],
      ["other", "other:manual", QUOTE],
    ]);
  });

  it("retires what only older versions stated on replace_source", async () => {
    const g = open();
    const first = await g.insert.text(TEXT, { source_id: "doc1", facts: FACTS });
    const joined = {
      entities: [
        { type: "Person", name: "Bob Diaz" },
        { type: "Team", name: "Payments" },
      ],
      relations: [{ from_entity: "person:bob-diaz", type: "JOINED", to_entity: "team:payments" }],
    } as FactsInput;
    const second = await g.insert.text("Bob Diaz joined Payments.", {
      source_id: "doc1",
      replace_source: true,
      facts: joined,
    });
    expect(second.source_diff!.retired).toEqual([first.relations[0]!.id]);
    expect(second.relations.map((relation) => relation.type)).toEqual(["JOINED"]);
  });

  it("retires what the facts no longer state on replace_source with the same text", async () => {
    const g = open();
    const joined = { from_entity: "person:bob-diaz", type: "JOINED", to_entity: "team:payments" };
    const both = {
      entities: [...FACTS.entities!, { type: "Person", name: "Bob Diaz" }],
      relations: [...FACTS.relations!, joined],
    } as FactsInput;
    const first = await g.insert.text(TEXT, { source_id: "doc1", facts: both });
    const [leads, bob] = ["LEADS", "JOINED"].map((kind) => first.relations.find((r) => r.type === kind)!.id);
    const second = await g.insert.text(TEXT, { source_id: "doc1", replace_source: true, facts: FACTS });
    expect(second.source_version).toBe(first.source_version);
    expect(second.source_diff).toEqual({ kept: [leads], added: [], retired: [bob] });
    expect(second.warnings.map((w) => [w.code, w.message])).toEqual([
      ["fact_retired_by_source", `relation ${bob} was retired: source doc1 no longer states it`],
    ]);
    const versions = await g.relations.versions(bob!);
    expect(versions.map((v) => [v.is_current, v.invalidated_by])).toEqual([[false, second.source_version]]);
  });

  it("keeps every call of a version written in several calls with restate false", async () => {
    const g = open();
    const last = await writeInCalls(g, false);
    expect(last.source_diff?.retired).toEqual([]);
    expect((await g.neighbors("company:acme", { direction: "in" })).relations).toHaveLength(6);
  });

  it("restates by default, so the last of several calls retires what earlier calls wrote", async () => {
    const g = open();
    const last = await writeInCalls(g, null);
    expect(last.source_diff?.retired).toHaveLength(4);
    expect((await g.neighbors("company:acme", { direction: "in" })).relations).toHaveLength(2);
  });

  it("retires only what a new version written in several calls drops", async () => {
    const g = open();
    const v2 = await writeV2(g, false);
    const kept = NAMES.slice(0, 5).map((n) => v2.ids[n.toLowerCase()]!);
    expect(v2.counts).toEqual([6, 6, 5]);
    expect(v2.retired).toEqual([[], [], [v2.ids.fay]]);
    const current = (await g.neighbors("company:acme", { direction: "in" })).relations.map((r) => r.id);
    expect(current.sort()).toEqual([...kept].sort());
    expect(await Promise.all(kept.map(async (id) => (await g.relations.versions(id)).length))).toEqual([1, 1, 1, 1, 1]);
    const workaround = open();
    const first = await writeV2(workaround, true);
    expect(first.counts).toEqual([2, 4, 5]);
    const versions = NAMES.slice(0, 5).map(
      async (n) => (await workaround.relations.versions(first.ids[n.toLowerCase()]!)).length,
    );
    expect(await Promise.all(versions)).toEqual([1, 1, 2, 2, 2]);
  });

  it("keeps a dropped fact with restate false and needs facts for restate", async () => {
    const g = open();
    const first = await g.insert.text(STAFF, { source_id: "staff", facts: STAFF_FACTS as FactsInput });
    const fay = first.relations.find((r) => r.from_entity === "person:fay")!.id;
    const second = await g.insert.text(STAFF, {
      source_id: "staff",
      replace_source: true,
      restate: false,
      facts: { entities: STAFF_FACTS.entities, relations: STAFF_FACTS.relations.slice(0, 5) } as FactsInput,
    });
    expect(second.source_diff?.retired).toEqual([]);
    expect(await g.relations.get(fay)).not.toBeNull();
    await expect(g.insert.text(STAFF, { source_id: "staff", replace_source: true, restate: false })).rejects.toThrow(
      /restate applies to facts/,
    );
    await expect(
      g.insert.text(STAFF, { source_id: "staff", facts: FACTS, restate: "no" as unknown as boolean }),
    ).rejects.toThrow(/restate must be a boolean, got string/);
  });

  it("retires what the facts no longer state on replace_source back to an older text", async () => {
    const g = open();
    const uses = (...tools: string[]): FactsInput => ({
      entities: [{ type: "Person", name: "Ann Lee" }, ...tools.map((t) => ({ type: "Tool", name: t }))],
      relations: tools.map((t) => ({ from_entity: "person:ann-lee", type: "USES", to_entity: `tool:${t}` })),
    });
    const first = await g.insert.text("Ann uses x, y and z.", { source_id: "a", facts: uses("x", "y", "z") });
    const [x, y] = ["x", "y"].map((t) => first.relations.find((r) => r.to_entity === `tool:${t}`)!.id);
    const second = await g.insert.text("Ann uses x, y and w.", {
      source_id: "a",
      replace_source: true,
      facts: uses("x", "y", "w"),
    });
    const w = second.relations.find((r) => r.to_entity === "tool:w")!.id;
    await g.insert.text("Ann uses w.", { source_id: "b", facts: uses("w") });
    const third = await g.insert.text("Ann uses x, y and z.", {
      source_id: "a",
      replace_source: true,
      facts: uses("x"),
    });
    expect(third.source_version).toBe(first.source_version);
    expect(third.source_diff!.retired).toEqual([y]);
    expect(third.warnings.map((wr) => [wr.code, wr.message])).toEqual([
      ["fact_retired_by_source", `relation ${y} was retired: source a no longer states it`],
    ]);
    expect(await g.relations.get(y!)).toBeNull();
    expect([(await g.relations.get(x!))!.source_count, (await g.relations.get(w))!.source_count]).toEqual([1, 1]);
  });

  it("retires preferences and reverses decisions only older versions stated on replace_source", async () => {
    const g = open();
    const first = await g.insert.text("Ann avoids mocks. Use Stripe.", { source_id: "note", facts: MEMORY });
    const [pref, dec] = [first.preferences[0]!, first.decisions[0]!];
    const replace = { source_id: "note", replace_source: true, facts: ADYEN };
    const second = await g.insert.text("Use Adyen.", replace);
    const reason = "only older versions of source note stated it";
    expect(second.warnings.map((w) => [w.code, w.message]).sort()).toEqual([
      ["fact_retired_by_source", `decision ${dec.id} was marked reversed: ${reason}`],
      ["fact_retired_by_source", `preference ${pref.id} was retired: ${reason}`],
    ]);
    const decisions = (await g.decisions.list()).items.map((d) => [d.title, d.status]).sort();
    expect(decisions).toEqual([
      ["Use Adyen", "active"],
      ["Use Stripe", "reversed"],
    ]);
    const [retired] = await g.preferences.versions(pref.id);
    expect([retired!.is_current, retired!.invalidated_by]).toEqual([false, second.source_version]);
    expect((await g.retrieve("what does Ann think of mocks")).context).not.toContain("Mocks");
    expect((await g.insert.text("Use Adyen.", replace)).warnings).toEqual([]);
  });

  it("keeps preferences and decisions another source states on replace_source", async () => {
    const g = open();
    const first = await g.insert.text("Ann avoids mocks. Use Stripe.", { source_id: "note", facts: MEMORY });
    await g.insert.text("Ann avoids mocks. Use Stripe.", { source_id: "other", facts: MEMORY });
    const second = await g.insert.text("Use Adyen.", { source_id: "note", replace_source: true, facts: ADYEN });
    expect(second.warnings).toEqual([]);
    expect((await g.preferences.get(first.preferences[0]!.id))!.is_current).toBe(true);
    expect((await g.decisions.get(first.decisions[0]!.id))!.status).toBe("active");
    const third = await g.insert.text("Use Adyen.", { source_id: "other", replace_source: true, facts: ADYEN });
    expect(third.warnings.map((w) => w.code)).toEqual(["fact_retired_by_source", "fact_retired_by_source"]);
    expect(await g.preferences.get(first.preferences[0]!.id)).toBeNull();
    expect((await g.decisions.get(first.decisions[0]!.id))!.status).toBe("reversed");
  });

  it("leaves a hand-written preference or decision current when a source drops it", async () => {
    const g = open();
    await g.entities.create("Ann Lee", "Person");
    await g.entities.create("Mocks", "Practice");
    const pref = await g.preferences.create("person:ann-lee", "practice", "practice:mocks", { stance: "disinterest" });
    const dec = await g.decisions.create("Use Stripe", { status: "active" });
    const stated = { ...MEMORY, decisions: [{ title: "Use Stripe", status: "active" as const }] };
    await g.insert.text("Ann avoids mocks. Use Stripe.", { source_id: "note", facts: stated });
    const second = await g.insert.text("Use Adyen.", { source_id: "note", replace_source: true, facts: ADYEN });
    expect(second.warnings).toEqual([]);
    expect((await g.preferences.get(pref.id))!.is_current).toBe(true);
    expect((await g.decisions.get(dec.id))!.status).toBe("active");
  });

  it("keeps a preference written by hand after a source retired it", async () => {
    const stated = { entities: MEMORY.entities, preferences: MEMORY.preferences };
    const drop = { source_id: "note", replace_source: true, facts: ADYEN };
    for (const byHand of [true, false]) {
      const g = open();
      const [pref] = (await g.insert.text("Ann avoids mocks.", { source_id: "note", facts: stated })).preferences;
      await g.insert.text("Use Adyen.", drop);
      if (byHand) await g.preferences.create("person:ann-lee", "practice", "practice:mocks", { stance: "disinterest" });
      await g.insert.text("Ann avoids mocks.", { source_id: "note", replace_source: true, facts: stated });
      const last = await g.insert.text("Use Adyen.", drop);
      const retired = `preference ${pref!.id} was retired: source note no longer states it`;
      expect(last.warnings.map((w) => w.message).includes(retired)).toBe(!byHand);
      expect((await g.preferences.get(pref!.id)) !== null).toBe(byHand);
    }
  });

  it.each([true, false])(
    "brings back the preference another source states when its opposite stance is withdrawn (removed %s)",
    async (removed) => {
      const g = open();
      const avoids = MEMORY.preferences![0]!;
      const likes = { entities: MEMORY.entities, preferences: [{ ...avoids, stance: "preference" as const }] };
      const [pref] = (await g.insert.text("Ann likes mocks.", { source_id: "likes", facts: likes })).preferences;
      await g.insert.text("Ann avoids mocks.", { source_id: "avoids", facts: { ...MEMORY, decisions: [] } });
      expect(await g.preferences.get(pref!.id)).toBeNull();
      if (removed) await g.insert.sync({ avoids: "" });
      else await g.insert.text("Use Adyen.", { source_id: "avoids", replace_source: true, facts: ADYEN });
      const items = (await g.preferences.list("person:ann-lee")).items;
      expect(items.map((p) => [p.id, p.stance])).toEqual([[pref!.id, "preference"]]);
    },
  );

  it("brings back a preference the text states again on replace_source", async () => {
    const g = open();
    const first = await g.insert.text("Ann avoids mocks. Use Stripe.", { source_id: "note", facts: MEMORY });
    const second = await g.insert.text("Use Adyen.", { source_id: "note", replace_source: true, facts: ADYEN });
    const back = { source_id: "note", replace_source: true, facts: MEMORY };
    const third = await g.insert.text("Ann avoids mocks. Use Stripe.", back);
    expect(third.preferences.map((p) => p.is_current)).toEqual([true]);
    const versions = await g.preferences.versions(first.preferences[0]!.id);
    expect(versions.map((v) => [v.is_current, v.invalidated_by ?? null]).sort()).toEqual([
      [false, second.source_version],
      [true, null],
    ]);
    expect((await g.preferences.get(first.preferences[0]!.id))!.is_current).toBe(true);
    expect((await g.decisions.get(first.decisions[0]!.id))!.status).toBe("active");
  });

  const STATED: FactsInput = { ...MEMORY, decisions: [{ title: "Use Stripe", outcome_entity: "tool:stripe" }] };

  it.each([false, true])(
    "brings back a decision its source reversed, not one reversed by hand, when the text states it again (removed %s)",
    async (removed) => {
      const g = open();
      const [dec] = (await g.insert.text("Use Stripe.", { source_id: "note", facts: STATED })).decisions;
      if (removed) await g.insert.sync({ note: "" });
      else await g.insert.text("Use Adyen.", { source_id: "note", replace_source: true, facts: ADYEN });
      expect((await g.decisions.get(dec!.id))!.status).toBe("reversed");
      await g.insert.text("Use Stripe.", { source_id: "note", replace_source: true, facts: STATED });
      expect((await g.decisions.get(dec!.id))!.status).toBe("completed");
      await g.decisions.update(dec!.id, { status: "reversed" });
      await g.insert.text("Use Stripe. Fees are low.", { source_id: "note", replace_source: true, facts: STATED });
      expect((await g.decisions.get(dec!.id))!.status).toBe("reversed");
    },
  );

  it("keeps a reversal the replacing text states when a later version gives no status", async () => {
    const g = open();
    const [dec] = (await g.insert.text("Use Stripe.", { source_id: "note", facts: STATED })).decisions;
    const reversed: FactsInput = { ...MEMORY, decisions: [{ ...STATED.decisions![0]!, status: "reversed" }] };
    await g.insert.text("Stripe was dropped.", { source_id: "note", replace_source: true, facts: reversed });
    expect((await g.decisions.get(dec!.id))!.status).toBe("reversed");
    await g.insert.text("Use Stripe, dropped.", { source_id: "note", replace_source: true, facts: STATED });
    expect((await g.decisions.get(dec!.id))!.status).toBe("reversed");
  });

  it.each([false, true])("retires preferences and decisions an entity merge moved (unmerge %s)", async (unmerge) => {
    const g = open();
    const relations = [{ from_entity: "person:ann-lee", type: "USES", to_entity: "tool:stripe" }];
    const decisions = [{ ...MEMORY.decisions![0]!, actor_entity: "person:ann-lee" }];
    const facts = { ...MEMORY, relations, decisions };
    const first = await g.insert.text("Ann avoids mocks. Ann uses Stripe.", { source_id: "note", facts });
    await g.entities.create("Annie", "Person");
    const moved = await g.entities.merge("person:annie", "person:ann-lee");
    if (unmerge) await g.entities.unmerge(moved.merges[0]!.id);
    const held = unmerge ? first : moved;
    const [rel, pref, dec] = [held.relations[0]!, held.preferences[0]!, held.decisions[0]!];
    const second = await g.insert.text("Use Adyen.", { source_id: "note", replace_source: true, facts: ADYEN });
    const reason = "only older versions of source note stated it";
    expect(second.warnings.map((w) => w.message).sort()).toEqual([
      `decision ${dec.id} was marked reversed: ${reason}`,
      `preference ${pref.id} was retired: ${reason}`,
      `relation ${rel.id} was retired: ${reason}`,
    ]);
    expect(await g.preferences.get(pref.id)).toBeNull();
    expect((await g.decisions.get(dec.id))!.status).toBe("reversed");
  });

  it("drops the source evidence of the preferences and decisions an entity delete removes", async () => {
    const g = open();
    const adyen = { subject_entity: "person:ann-lee", key: "tool", value_entity: "tool:adyen" };
    const facts = { ...MEMORY, preferences: [...MEMORY.preferences!, adyen] };
    const first = await g.insert.text("Ann avoids mocks. Use Stripe.", { source_id: "note", facts });
    const kept = first.preferences.find((p) => p.value_entity === "tool:adyen")!.id;
    await g.entities.delete("practice:mocks");
    await g.entities.delete("tool:stripe");
    await g.entities.create("Mocks", "Practice");
    await g.entities.create("Stripe", "Tool");
    const pref = await g.preferences.create("person:ann-lee", "practice", "practice:mocks", { stance: "disinterest" });
    const dec = await g.decisions.create("Use Stripe", { outcome_entity: "tool:stripe", status: "active" });
    expect([pref.id, kept].sort()).toEqual(first.preferences.map((p) => p.id).sort());
    expect(dec.id).toBe(first.decisions[0]!.id);
    const second = await g.insert.text("Use Adyen.", { source_id: "note", replace_source: true, facts: ADYEN });
    const reason = "only older versions of source note stated it";
    expect(second.warnings.map((w) => w.message)).toEqual([`preference ${kept} was retired: ${reason}`]);
    expect((await g.preferences.get(pref.id))!.is_current).toBe(true);
    expect((await g.decisions.get(dec.id))!.status).toBe("active");
  });

  it("rejects caller facts outside the schema in strict mode", async () => {
    const g = open({ schema: { entities: [{ name: "Person" }] }, schema_mode: "strict" });
    const error = await g.insert.text(TEXT, { source_id: "doc1", facts: FACTS }).catch((exc: unknown) => exc);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).code).toBe("schema_violation");
    expect((await g.entities.list()).items).toEqual([]);
  });

  it.each([{ instructions: { entities: "people" } }, { prompts: {} }])("rejects facts with %o", async (extra) => {
    const g = open();
    const error = await g.insert.text(TEXT, { source_id: "doc1", facts: FACTS, ...extra }).catch((exc: unknown) => exc);
    expect(error).toBeInstanceOf(ValidationError);
    expect([(error as ValidationError).code, (error as ValidationError).field]).toEqual(["invalid_argument", "facts"]);
    expect((error as ValidationError).message).toBe(
      "instructions and prompts guide extraction, which facts skip; pass one or the other",
    );
    expect((await g.entities.list()).items).toEqual([]);
  });

  it.each(["a\x00b", "a\ud800b"])(
    "refuses an evidence quote with NUL or a lone surrogate before any write",
    async (quote) => {
      const g = open();
      const relation = { ...FACTS.relations![0]!, evidence: [{ quote }] };
      const facts = { ...FACTS, relations: [relation] } as FactsInput;
      for (const call of [
        () => g.insert.text(TEXT, { source_id: "doc1", facts }),
        () => g.insert.facts(facts, { source_id: "doc2" }),
      ]) {
        const error = await call().catch((exc: unknown) => exc);
        expect(error).toBeInstanceOf(ValidationError);
        expect((error as ValidationError).message).toBe(NUL_QUOTE_MESSAGE);
        expect((error as ValidationError).code).toBe("invalid_argument");
      }
      expect((await g.entities.list()).items).toEqual([]);
      expect((await g.relations.list()).items).toEqual([]);
    },
  );

  it("refuses a NUL quote on a relation created by hand but keeps a control character", async () => {
    const g = open();
    await g.insert.facts({ entities: FACTS.entities });
    const error = await g.relations
      .create("person:ann-lee", "LEADS", "team:payments", { evidence: [{ source_id: "s", quote: "a\x00b" }] })
      .catch((exc: unknown) => exc);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).message).toBe(NUL_QUOTE_MESSAGE);
    const kept = await g.relations.create("person:ann-lee", "LEADS", "team:payments", {
      evidence: [{ source_id: "s", quote: "a\x07b" }],
    });
    expect((await g.relations.evidence(kept.id)).items.map((ev) => ev.quote)).toEqual(["a\x07b"]);
  });
});

it("passes restate false from the CLI and MCP to the last call of a split version", async () => {
  const uri = tempKuzu("sg-withfacts-restate-");
  const dir = tempDir("sg-withfacts-restate-");
  const chunks = [STAFF_FACTS.relations.slice(0, 2), STAFF_FACTS.relations.slice(2, 4), STAFF_FACTS.relations.slice(4)];
  const paths = chunks.map((chunk, i) => {
    const path = join(dir, `part${i}.json`);
    writeFileSync(path, JSON.stringify({ entities: i === 0 ? STAFF_FACTS.entities : [], relations: chunk }));
    return path;
  });
  const flags = ["--store", "kuzu", "--uri", uri, "--namespace", "withfacts-restate"];
  const out: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    out.push(String(chunk));
    (rest.find((r) => typeof r === "function") as (() => void) | undefined)?.();
    return true;
  });
  const cliRetired = async (source: string, extra: string[]) => {
    for (const [i, path] of paths.entries()) {
      out.length = 0;
      const last = i === paths.length - 1 ? ["--replace-source", ...extra] : [];
      expect(await main([...flags, "insert", "text", STAFF, "--source-id", source, "--facts", path, ...last])).toBe(0);
    }
    return (JSON.parse(out.join("")) as { source_diff: { retired: string[] } }).source_diff.retired;
  };
  try {
    expect(await cliRetired("cli-default", [])).toHaveLength(4);
    expect(await cliRetired("cli-split", ["--no-restate"])).toEqual([]);
  } finally {
    write.mockRestore();
  }
  await configure({ ...DEFAULT_SETTINGS, store: "kuzu", uri, namespace: "withfacts-restate-mcp", tools: "all" });
  try {
    for (const [source, restate, retired] of [
      ["mcp-default", null, 4],
      ["mcp-split", false, 0],
    ] as const) {
      let result: unknown = null;
      for (const [i, chunk] of chunks.entries()) {
        const last = i === chunks.length - 1;
        const call = await callTool("insert_text", {
          text: STAFF,
          source_id: source,
          replace_source: last,
          restate: last ? restate : null,
          facts: { entities: i === 0 ? STAFF_FACTS.entities : [], relations: chunk },
        });
        expect(call.isError).toBe(false);
        result = call.result;
      }
      expect((result as { counts: { source_diff: { retired: number } } }).counts.source_diff.retired).toBe(retired);
    }
  } finally {
    await close();
  }
});

it("takes facts with the text through the CLI and MCP", async () => {
  const uri = tempKuzu("sg-withfacts-cli-");
  const path = join(tempDir("sg-withfacts-"), "facts.json");
  writeFileSync(path, JSON.stringify(FACTS));
  const flags = ["--store", "kuzu", "--uri", uri, "--namespace", "withfacts"];
  const out: string[] = [];
  const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    out.push(String(chunk));
    (rest.find((r) => typeof r === "function") as (() => void) | undefined)?.();
    return true;
  });
  try {
    expect(await main([...flags, "insert", "text", TEXT, "--source-id", "doc1", "--facts", path])).toBe(0);
    const inserted = JSON.parse(out.join("")) as { entities: Array<{ type: string }> };
    expect(inserted.entities.map((entity) => entity.type).sort()).toEqual(["Person", "Team"]);
  } finally {
    write.mockRestore();
  }
  await configure({ ...DEFAULT_SETTINGS, store: "kuzu", uri, namespace: "withfacts-mcp" });
  try {
    const { result, isError } = await callTool("insert_text", { text: TEXT, source_id: "doc1", facts: FACTS });
    expect(isError).toBe(false);
    const [relationId] = (result as { relations: string[] }).relations;
    expect(((await callTool("get_relation", { id: relationId })).result as { type: string }).type).toBe("LEADS");
  } finally {
    await close();
  }
});
