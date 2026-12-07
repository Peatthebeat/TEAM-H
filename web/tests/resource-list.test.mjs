import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/form-helper/resource-list.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
});
const translations = {
  opensNewTab: "(opens in new tab)",
  liveSource: () => "Live source",
  googleGroundedSource: () => "Google source",
  reviewedSnapshot: () => "Reviewed snapshot",
  unreviewedSavedGuidance: "From saved guidance",
};
const exports = {};

vm.runInNewContext(outputText, {
  exports,
  URL,
  require(name) {
    if (name === "react/jsx-runtime") return jsx;
    if (name === "cn") return { cn: (...classes) => classes.filter(Boolean).join(" ") };
    if (name === "@/lib/text") return { isAllowedGovUrl: () => true };
    if (name === "@/lib/official/hosts") return { isGoogleGroundingRedirect: () => false };
    if (name === "./i18n") {
      return { englishOnly: () => "en", useI18n: () => ({ lang: "en", t: translations }) };
    }
    assert.fail(`Unexpected import: ${name}`);
  },
}, { filename: "resource-list.tsx" });

const resource = {
  id: "student-aid",
  title: "Student Aid forms",
  url: "https://www.saskatchewan.ca/residents/education-and-learning/saskatchewan-student-aid",
  department: "Government of Saskatchewan",
  description: "Applications and forms.",
  tags: [],
  provenance: { kind: "saved_guidance", reviewedAt: null },
};

test("saved official links show their provenance in the shared resource list", () => {
  const html = renderToStaticMarkup(React.createElement(exports.ResourceList, { resources: [resource] }));
  assert.match(html, /Student Aid forms/);
  assert.match(html, /www\.saskatchewan\.ca/);
  assert.match(html, /From saved guidance/);

  const demo = renderToStaticMarkup(React.createElement(exports.ResourceList, {
    resources: [resource],
    showSavedGuidance: false,
  }));
  assert.match(demo, /Student Aid forms/);
  assert.doesNotMatch(demo, /From saved guidance/);
});
