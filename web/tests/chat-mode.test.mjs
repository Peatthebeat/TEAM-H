import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";

function compile(path) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}

const source = compile("../src/components/form-helper/form-helper-app.tsx");
const chatStream = {};
vm.runInNewContext(compile("../src/lib/chat-stream.ts"), {
  exports: chatStream, require: () => ({}), TextDecoder,
});
const translations = {};
vm.runInNewContext(compile("../src/components/form-helper/i18n.ts") + "\nexports.dicts = DICTS;", {
  exports: translations, require: () => ({}),
});

const settle = () => new Promise((resolve) => setImmediate(resolve));
const pdf = { name: "test.pdf", size: 8, arrayBuffer: async () => new TextEncoder().encode("%PDF-1.7").buffer };

function mount({ language = "en", failPdf = false, fields = [], formNumber, demoMode = false } = {}) {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let tree;
  const calls = [];
  const apiRequests = [];
  const staticRequests = [];
  const streams = [];
  const demoReplies = [];
  const demoWaits = [];
  const demoExplanations = [];
  const demoAssociations = [];
  const errors = [];
  const components = Object.fromEntries(
    ["ChatPanel", "FieldPanel", "FormViewer", "Landing", "Route", "WorkspacePanels"].map((name) => [name, name]),
  );
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
      return [slots[index], (value) => { slots[index] = typeof value === "function" ? value(slots[index]) : value; }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useEffect(effect) { effects.push(effect); },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
  };
  const imports = {
    react,
    "react/jsx-runtime": jsx,
    "lucide-react": { FileUpIcon: "FileUpIcon", InfoIcon: "InfoIcon", LockIcon: "LockIcon", RotateCcwIcon: "RotateCcwIcon" },
    sonner: { toast: { info() {}, warning() {}, error: (...args) => errors.push(args) } },
    cn: { cn: (...classes) => classes.filter(Boolean).join(" ") },
    "@/hooks/use-media-query": { useMediaQuery: () => true },
    "@/lib/context-association": {
      applyAssociation(field, selection) {
        return selection.status === "resolved" ? { ...field, label: "Locally matched question" } : field;
      },
    },
    "@/lib/chat-stream": chatStream,
    "@/lib/field-context": { summarizeField: (field) => field },
    "@/lib/pdf/extract": { loadForm: async (_data, fileName) => {
      if (failPdf) throw new Error("Unreadable PDF");
      return { fileName, formNumber, pageCount: 1, fields, doc: { loadingTask: { destroy() {} } } };
    } },
    "@/lib/demo": {
      getDemoChatReply(input) {
        demoReplies.push(input);
        return {
          text: input.message?.includes("Saskatchewan")
            ? "Saved official Student Aid result."
            : "Local demo reply.",
          demoFieldId: input.selectedField?.id ?? input.previousField?.id,
          resources: input.message?.includes("Saskatchewan")
            ? [{ id: "student-aid", title: "Student Aid forms", url: "https://www.saskatchewan.ca/forms" }]
            : undefined,
        };
      },
      getDemoFieldExplanation(...args) {
        demoExplanations.push(args);
        return { fieldId: args[0].id, meaning: "Local field explanation." };
      },
      getDemoContextSelection(field) {
        demoAssociations.push(field);
        return { status: "uncertain" };
      },
    },
    "./i18n": { useI18n: () => ({ lang: language, t: translations.dicts[language] }), setLang() {} },
    "./styles": {},
    ...Object.fromEntries(Object.entries(components).map(([name, component]) => [
      `./${name.replace(/[A-Z]/g, (letter, index) => `${index ? "-" : ""}${letter.toLowerCase()}`)}`,
      { [name]: component },
    ])),
  };
  const exports = {};
  vm.runInNewContext(source, {
    exports, crypto: webcrypto, AbortController, TextDecoder, Uint8Array,
    console: { error() {} },
    document: { documentElement: {}, getElementById: () => null, querySelector: () => null },
    window: {
      setTimeout(callback, delay) {
        if (demoMode && delay === 1000) return demoWaits.push(callback);
        return setTimeout(callback, delay);
      },
      clearTimeout, scrollTo() {}, matchMedia: () => ({ matches: true }),
    },
    requestAnimationFrame: (fn) => fn(),
    fetch: async (url, options) => {
      if (url === "/forms/pptc153.pdf") {
        staticRequests.push(url);
        return { ok: true, arrayBuffer: async () => new TextEncoder().encode("%PDF-1.7").buffer };
      }
      if (url.startsWith("/api/")) apiRequests.push(url);
      if (url === "/api/explain") return { ok: true, json: async () => ({ meaning: "Field explanation." }) };
      calls.push({ url, ...options, payload: JSON.parse(options.body) });
      let controller;
      const body = new ReadableStream({ start(value) { controller = value; } });
      options.signal.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")));
      const frame = (event) => controller.enqueue(
        new TextEncoder().encode(`data: ${JSON.stringify({ version: 1, ...event })}\n\n`),
      );
      streams.push({
        write: (text) => frame({ type: "delta", text }),
        lookup: (outcome) => frame({ type: "lookup", outcome, sources: [] }),
        interrupt: () => controller.close(),
        end: () => {
          frame({ type: "complete", complete: true });
          controller.close();
        },
      });
      return { ok: true, body, headers: new Map([["content-type", "text/event-stream"]]) };
    },
    require(name) {
      assert.ok(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
      return imports[name];
    },
  });
  function render() {
    cursor = 0;
    effects = [];
    tree = exports.FormHelperApp({ demoMode });
    effects.forEach((effect) => effect());
  }
  function find(predicate, node = tree) {
    if (!node || typeof node !== "object") return undefined;
    if (predicate(node)) return node;
    for (const child of [node.props?.children].flat(Infinity)) {
      const match = find(predicate, child ?? null);
      if (match) return match;
    }
  }
  const component = (type) => find((node) => node.type === type)?.props;
  render();
  return {
    render, find, component, calls, apiRequests, staticRequests, streams, errors,
    demoReplies, demoExplanations, demoAssociations,
    async finishThinking() {
      assert.equal(demoWaits.length, 1);
      demoWaits.shift()();
      await settle();
      render();
    },
    start() { component("Landing").onStartChat(); render(); },
    async upload(file = pdf) {
      const input = find((node) => node.type === "input" && node.props.type === "file");
      input.props.onChange({ target: { files: [file], value: file.name } });
      await settle();
      render();
    },
    reset() {
      find((node) => node.type === "button" && node.props.children?.[1]?.type === "span" &&
        node.props.children[1].props.children === translations.dicts[language].newSession).props.onClick();
      render();
    },
  };
}

test("asking about new fields retains history and clearing field context does not reset conversation", async () => {
  const fields = ["Name", "Signature"].map((label, index) => ({
    id: `field-${index}`, label, type: "text", page: 1, section: "",
    context: { status: "resolved", source: "layout", question: label, instructions: [] },
  }));
  const app = mount({ fields });
  app.start();
  await app.upload();
  app.streams[0].write("A form overview.");
  app.streams[0].end();
  await settle();
  app.render();
  for (const [index, field] of fields.entries()) {
    app.component("FieldPanel").onAsk(field);
    await settle();
    const payload = app.calls[index + 1].payload;
    assert.equal(payload.intent, "field");
    assert.equal(payload.selectedFieldId, field.id);
    assert.deepEqual(payload.form.fields.map((item) => item.id), [field.id]);
    assert.ok(payload.history.some((turn) => turn.text === "A form overview."));
    if (index) assert.ok(payload.history.some((turn) => turn.text === "Previous field explanation."));
    app.streams[index + 1].write("Previous field explanation.");
    app.streams[index + 1].end();
    await settle();
    app.render();
  }
  app.component("ChatPanel").onClearAsking();
  app.render();
  app.component("ChatPanel").onSend("Switch topics: what is a guarantor?");
  await settle();
  assert.equal(app.calls[3].payload.selectedFieldId, undefined);
  assert.ok(app.calls[3].payload.history.some((turn) => turn.text === "Previous field explanation."));
  app.streams[3].end();
  await settle();
  app.reset();
});

test("lookup scope survives interrupted and metadata-only answers and changes with the topic", async () => {
  const app = mount();
  app.start();
  app.component("ChatPanel").onSend("Passport fees");
  await settle();
  app.streams[0].lookup({ status: "verified", reason: "ok", partial: false, serviceId: "passport", jurisdiction: "federal", facetId: "fees", passportMode: "renewal" });
  app.streams[0].end();
  await settle();
  app.render();
  app.component("ChatPanel").onSend("What documents do I need?");
  await settle();
  app.streams[1].interrupt();
  await settle();
  app.render();
  app.component("ChatPanel").onSend("What about the fees?");
  await settle();
  assert.deepEqual(app.calls[2].payload.lookupContext, { serviceId: "passport", jurisdiction: "federal", facetId: "fees", passportMode: "renewal" });
  app.streams[2].lookup({ status: "clarification_required", reason: "invalid_selection", partial: false });
  app.streams[2].end();
  await settle();
  app.render();
  app.component("ChatPanel").onSend("Still passport?");
  await settle();
  assert.equal(app.calls[3].payload.lookupContext.serviceId, "passport");
  app.streams[3].lookup({ status: "verified", reason: "ok", partial: false, serviceId: "pension", jurisdiction: "federal" });
  app.streams[3].end();
  await settle();
  app.render();
  app.component("ChatPanel").onSend("And fees?");
  await settle();
  assert.deepEqual(app.calls[4].payload.lookupContext, { serviceId: "pension", jurisdiction: "federal" });
  app.reset();
  app.start();
  app.component("ChatPanel").onSend("A new question");
  await settle();
  assert.deepEqual(app.calls[5].payload.lookupContext, {});
  app.reset();
});

test("lookup scopes migrate with conversations and remain isolated between documents", async () => {
  const app = mount();
  app.start();
  app.component("ChatPanel").onSend("Passport fees");
  await settle();
  app.streams[0].lookup({ status: "verified", reason: "ok", partial: false, serviceId: "passport", jurisdiction: "federal" });
  app.streams[0].end();
  await settle();
  app.render();
  await app.upload();
  assert.equal(app.calls[1].payload.lookupContext.serviceId, "passport");
  app.streams[1].end();
  await settle();
  app.render();
  const first = app.component("FormViewer").activeKey;
  await app.component("FormViewer").onFile({ ...pdf, name: "other.pdf" });
  app.render();
  assert.deepEqual(app.calls[2].payload.lookupContext, {});
  app.streams[2].lookup({ status: "verified", reason: "ok", partial: false, serviceId: "pension", jurisdiction: "federal" });
  app.streams[2].end();
  await settle();
  app.render();
  const second = app.component("FormViewer").activeKey;
  app.component("FormViewer").onSwitch(first);
  app.render();
  app.component("ChatPanel").onSend("Follow up");
  await settle();
  assert.equal(app.calls[3].payload.lookupContext.serviceId, "passport");
  app.streams[3].end();
  await settle();
  app.render();
  app.component("FormViewer").onClose(second);
  app.render();
  app.component("FormViewer").onClose(first);
  app.render();
  app.component("ChatPanel").onSend("Back in chat");
  await settle();
  assert.equal(app.calls[4].payload.lookupContext.serviceId, "passport");
  app.reset();
});

for (const language of ["en", "fr"]) {
  test(`header uses the formER name and localized home label in ${language}`, () => {
    const app = mount({ language });
    assert.ok(app.find((node) =>
      node.type === "button" &&
      node.props["aria-label"] === `formER${language === "en" ? ", home" : ", accueil"}`,
    ));
  });

  test(`10 MB upload boundary matches the requirement in ${language}`, async () => {
    const app = mount({ language });
    const data = new Uint8Array(10 * 1024 * 1024);
    data.set(new TextEncoder().encode("%PDF-1.7"));
    await app.component("Landing").onFile({
      name: "limit.pdf", size: data.byteLength, arrayBuffer: async () => data.buffer,
    });
    app.render();
    assert.equal(app.errors.length, 0);
    assert.ok(app.component("FormViewer"));
    app.streams[0].end();
    await settle();
    const rejected = mount({ language });
    await rejected.component("Landing").onFile({
      name: "too-large.pdf", size: data.byteLength + 1,
      arrayBuffer: async () => assert.fail("Oversized PDFs must be rejected before reading"),
    });
    assert.equal(rejected.errors.length, 1);
    assert.equal(rejected.errors[0][0], translations.dicts[language].tooLargeTitle);
    assert.match(rejected.errors[0][1].description,
      language === "en" ? /10 MB or less/ : /10 Mo ou moins/);
  });
}

test("landing starts chat without a PDF; requests omit form context", async () => {
  const app = mount();
  assert.ok(app.component("Landing").onStartChat);
  app.start();
  assert.equal(app.component("FormViewer"), undefined);
  assert.ok(app.find((node) => node.props?.id === "chat-only-title"));
  app.component("ChatPanel").onSend("How do I renew my passport?");
  await settle();
  app.render();
  assert.equal(app.calls[0].payload.form, undefined);
  assert.equal(app.calls[0].payload.message, "How do I renew my passport?");
  app.streams[0].write("Check the official passport page.");
  app.streams[0].end();
  await settle();
  app.render();
  assert.equal(app.component("ChatPanel").messages.length, 2);
  app.reset();
  assert.ok(app.component("Landing"));
  app.start();
  assert.equal(app.component("ChatPanel").messages.length, 0);
});

test("adding a PDF carries chat into Ask, retains preview features, and supplies form context", async () => {
  const app = mount();
  app.start();
  app.component("ChatPanel").onSend("Help with a form");
  await settle();
  app.streams[0].write("Add your blank PDF.");
  app.streams[0].end();
  await settle();
  app.render();
  await app.upload();
  assert.ok(app.component("Route"));
  assert.ok(app.component("FormViewer"));
  assert.ok(app.component("FieldPanel"));
  assert.equal(app.find((node) => node.props?.id === "panel-ask").props.hidden, false);
  assert.equal(app.component("ChatPanel").messages[0].text, "Help with a form");
  assert.equal(app.calls[1].payload.intent, "overview");
  assert.equal(app.calls[1].payload.form.fileName, pdf.name);
  assert.equal(app.calls[1].payload.history.length, 2);
  app.streams[1].write("Here is the form overview.");
  app.streams[1].end();
  await settle();
  app.render();
  const viewer = app.component("FormViewer");
  viewer.onClose(viewer.activeKey);
  app.render();
  assert.equal(app.component("FormViewer"), undefined);
  assert.ok(app.find((node) => node.props?.id === "chat-only-title"));
  assert.equal(app.component("ChatPanel").messages.at(-1).text, "Here is the form overview.");
  app.reset();
});

test("an in-flight general answer finishes in the PDF chat without a second request", async () => {
  const app = mount();
  app.start();
  app.component("ChatPanel").onSend("Help me get started");
  await settle();
  app.streams[0].write("First, ");
  await settle();
  app.render();
  await app.upload();
  assert.equal(app.calls.length, 1);
  assert.equal(app.component("ChatPanel").pending, true);
  app.streams[0].write("check the official instructions.");
  app.streams[0].end();
  await settle();
  app.render();
  assert.equal(app.component("ChatPanel").pending, false);
  assert.equal(app.component("ChatPanel").messages.at(-1).text, "First, check the official instructions.");
  app.reset();
});

test("closing the PDF aborts a migrated request and removes its incomplete answer", async () => {
  const app = mount();
  app.start();
  app.component("ChatPanel").onSend("Help");
  await settle();
  app.render();
  await app.upload();
  const viewer = app.component("FormViewer");
  viewer.onClose(viewer.activeKey);
  await settle();
  app.render();
  assert.equal(app.calls[0].signal.aborted, true);
  assert.equal(app.component("ChatPanel").pending, false);
  assert.equal(app.component("ChatPanel").messages.length, 1);
  app.reset();
});

test("invalid or unreadable PDFs keep chat open with a visible error", async () => {
  for (const failPdf of [false, true]) {
    const app = mount({ failPdf });
    app.start();
    await app.upload(failPdf ? pdf : {
      name: "not.pdf", size: 3, arrayBuffer: async () => new TextEncoder().encode("bad").buffer,
    });
    assert.equal(app.component("FormViewer"), undefined);
    assert.ok(app.find((node) => node.props?.id === "chat-only-title"));
    assert.equal(app.errors.length, 1);
    app.reset();
  }
});

test("chat-only heading and PDF action follow the interface language", () => {
  const app = mount({ language: "fr" });
  app.start();
  assert.equal(app.find((node) => node.props?.id === "chat-only-title").props.children, translations.dicts.fr.chatTitle);
  assert.ok(app.find((node) => node.props?.["aria-label"] === translations.dicts.fr.addPdf));
  app.reset();
});

test("New session aborts a pending chat and prevents late answers from returning", async () => {
  const app = mount();
  app.start();
  app.component("ChatPanel").onSend("Help");
  await settle();
  app.render();
  app.reset();
  await settle();
  app.render();
  assert.equal(app.calls[0].signal.aborted, true);
  assert.ok(app.component("Landing"));
  app.start();
  assert.equal(app.component("ChatPanel").messages.length, 0);
  assert.equal(app.component("ChatPanel").pending, false);
  app.reset();
});

test("starting with a PDF still opens field mode and closes back to landing", async () => {
  const app = mount();
  await app.component("Landing").onFile(pdf);
  app.render();
  assert.equal(app.find((node) => node.props?.id === "panel-field").props.hidden, false);
  const viewer = app.component("FormViewer");
  viewer.onClose(viewer.activeKey);
  await settle();
  app.render();
  assert.ok(app.component("Landing"));
  assert.equal(app.calls[0].signal.aborted, true);
});

test("/demo uses the live app flow with local replies and no API calls", async () => {
  const field = {
    id: "parents-surname",
    path: "form.PersonalInfo.MaidenName",
    label: "Surname of parent(s) at their birth",
    type: "text",
    page: 1,
    section: "Personal information",
    context: { status: "ambiguous", source: "layout", instructions: [] },
    contextCandidates: { blocks: [{ id: "label", text: "Parent surname", rect: [0, 0, 1, 1] }], widgets: [{ rect: [0, 0, 1, 1] }] },
  };
  const app = mount({ fields: [field], formNumber: "PPTC 153", demoMode: true });
  assert.equal(app.component("Landing").onStartDemo, undefined);
  app.component("Landing").onSample();
  await settle();
  app.render();

  assert.deepEqual(app.staticRequests, ["/forms/pptc153.pdf"]);
  assert.deepEqual(app.apiRequests, []);
  assert.equal(app.component("ChatPanel").pending, true);
  assert.equal(app.component("ChatPanel").showThinkingSkeleton, true);
  assert.equal(app.component("ChatPanel").messages.at(-1).text, "");
  assert.equal(app.demoReplies.length, 0);
  await app.finishThinking();
  assert.equal(app.component("ChatPanel").pending, false);
  assert.equal(app.demoReplies[0].intent, "overview");
  assert.equal(app.demoReplies[0].form.formNumber, "PPTC 153");
  assert.equal(app.component("ChatPanel").messages.at(-1).text, "Local demo reply.");

  app.component("FieldPanel").onSelect(field.id);
  await app.finishThinking();
  assert.equal(app.demoExplanations.length, 1);
  app.component("FieldPanel").onIdentify(field);
  await app.finishThinking();
  assert.equal(app.demoAssociations.length, 1);
  assert.deepEqual(app.apiRequests, []);

  app.component("FieldPanel").onAsk(field);
  await app.finishThinking();
  app.component("ChatPanel").onClearAsking();
  app.render();
  app.component("ChatPanel").onSend("Explain in one line.");
  await app.finishThinking();
  assert.equal(app.demoReplies.at(-1).selectedField, undefined);
  assert.equal(app.demoReplies.at(-1).previousField.id, field.id);
  app.component("ChatPanel").onSend("Where do I download the Saskatchewan Student Aid form from?");
  await app.finishThinking();
  assert.equal(app.demoReplies.length, 4);
  assert.equal(app.demoReplies.at(-1).message, "Where do I download the Saskatchewan Student Aid form from?");
  assert.deepEqual(app.apiRequests, []);

  await app.component("FormViewer").onFile({ ...pdf, name: "downloaded-student-aid.pdf" });
  await app.finishThinking();
  assert.deepEqual(app.apiRequests, []);
});
