import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";

const source = readFileSync(new URL("../src/lib/demo.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

const parentField = {
  id: "parents-surname",
  path: "form.PersonalInfo.MaidenName",
  page: 1,
  type: "text",
  label: "Surname of parent(s) at their birth",
  section: "Personal information",
};
const baseExplanation = {
  fieldId: parentField.id,
  meaning: "The surname each of your parents had when they were born.",
  whatToEnter: "Write your parents' surnames at birth, which may differ from their current surnames.",
  commonMistakes: ["Entering a parent's married name instead of their surname at birth"],
  sources: [{ id: "source", title: "Passport guidance" }],
  grounded: false,
};
const resources = {
  "passport-change-name": {
    id: "passport-change-name",
    title: "Change the name in your passport",
    url: "https://www.canada.ca/en/immigration-refugees-citizenship/services/canadian-passports/change-name.html",
    department: "IRCC",
    description: "Name changes.",
    tags: [],
    provenance: { kind: "saved_guidance", reviewedAt: null },
  },
  "sk-student-aid-forms": {
    id: "sk-student-aid-forms",
    title: "Saskatchewan Student Aid — printable applications and forms",
    url: "https://www.saskatchewan.ca/residents/education-and-learning/saskatchewan-student-aid/student-loans-and-grants/printable-applications-and-forms",
    department: "Government of Saskatchewan",
    description: "Official applications and forms.",
    tags: [],
    provenance: { kind: "saved_guidance", reviewedAt: null },
  },
};

const exports = {};
vm.runInNewContext(outputText, {
  exports,
  require(name) {
    if (name === "@/lib/assistant") return { buildOverview: () => ({ title: "Sample form" }) };
    if (name === "@/lib/catalog/resources") {
      return { getResources: (ids) => ids.flatMap((id) => resources[id] ? [resources[id]] : []) };
    }
    if (name === "@/lib/explain") return { explainField: () => baseExplanation };
    assert.fail(`Unexpected import: ${name}`);
  },
}, { filename: "demo.ts" });

test("passport parent-birth-surname guidance is complete and localized", () => {
  const english = exports.getDemoFieldExplanation(parentField, "PPTC 153", "en");
  assert.match(english.meaning, /each of your parents had when they were born/);
  assert.match(english.whatToEnter, /may differ from their current surnames/);
  assert.match(english.formatExample, /Fictional example/);
  assert.ok(english.keyPoints.items.length >= 2);
  assert.equal(english.grounded, false);
  assert.equal(english.sources[0].provenance.kind, "saved_guidance");

  const french = exports.getDemoFieldExplanation(parentField, "PPTC 153", "fr");
  assert.equal(french.contentLanguage, "fr");
  assert.match(french.meaning, /à la naissance/);
  assert.match(french.whatToEnter, /nom actuel/);
  assert.match(french.formatExample, /Exemple fictif/);
  assert.match(french.commonMistakes[0], /nom à la naissance/);
});

test("Saskatchewan Student Aid search shows the official forms page without demo-only copy", () => {
  const reply = exports.getDemoChatReply({
    message: "Where do I download the Saskatchewan Student Aid form from?",
    history: [],
    language: "en",
  });
  assert.match(reply.text, /Government of Saskatchewan's Student Aid page/);
  assert.doesNotMatch(reply.text, /saved guidance|saved official|offline demo/i);
  assert.equal(reply.resources[0].url, resources["sk-student-aid-forms"].url);
  assert.equal(reply.resources[0].provenance.kind, "saved_guidance");
});

test("demo context matching resolves only unique printed labels", () => {
  const field = {
    ...parentField,
    tooltip: undefined,
    context: { status: "ambiguous", source: "layout", question: parentField.label, instructions: [] },
    contextCandidates: {
      blocks: [{ id: "question", text: parentField.label, rect: [0, 0, 1, 1] }],
      widgets: [{ rect: [0, 0, 1, 1] }],
    },
  };
  assert.deepEqual(JSON.parse(JSON.stringify(exports.getDemoContextSelection(field))), {
    status: "resolved",
    questionBlockIds: ["question"],
    instructionBlockIds: [],
    optionBlockIds: [],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(exports.getDemoContextSelection({
    ...field,
    contextCandidates: { ...field.contextCandidates, blocks: [{ id: "other", text: "Other", rect: [0, 0, 1, 1] }] },
  }))), { status: "uncertain" });
});

test("selected-field follow-ups and simpler answers are deterministic in both languages", () => {
  const followUp = exports.getDemoChatReply({
    message: "Can you explain it differently?",
    selectedField: parentField,
    form: { formNumber: "PPTC 153", pageCount: 8, fields: [parentField] },
    history: [],
    language: "en",
  });
  assert.match(followUp.text, /family name your mother and father had at birth/);

  const simpler = exports.getDemoChatReply({
    message: "Je ne comprends pas, pouvez-vous expliquer plus simplement ?",
    form: { formNumber: "PPTC 153", pageCount: 8, fields: [parentField] },
    history: [{
      role: "assistant",
      text: "**Surname of parent(s) at their birth** asks for each parent's birth name.",
    }],
    language: "fr",
  });
  assert.match(simpler.text, /En bref/);
  assert.match(simpler.text, /à la naissance/);
});

test("one-line field requests return one concise line", () => {
  const reply = exports.getDemoChatReply({
    message: "explain in one line",
    selectedField: parentField,
    form: { formNumber: "PPTC 153", pageCount: 8, fields: [parentField] },
    history: [],
    language: "en",
  });
  assert.equal(reply.text.split(/\r?\n/).length, 1);
  assert.ok(reply.text.length < 150);
  assert.equal(reply.text, "Enter each parent's surname as it was at birth.");
});

test("one-line requests use the concise field guidance for other fields too", () => {
  const field = {
    ...parentField,
    id: "birth-date",
    path: "form.PersonalInfo.DateOfBirth",
    label: "Date of birth",
  };
  const reply = exports.getDemoChatReply({
    message: "explain in one line",
    selectedField: field,
    form: { formNumber: "PPTC 153", pageCount: 8, fields: [field] },
    history: [],
    language: "en",
  });
  assert.equal(reply.text, baseExplanation.whatToEnter);
});
