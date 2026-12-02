import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import * as jsx from "react/jsx-runtime";
import ts from "typescript";

const source = readFileSync(new URL("../src/app/demo/page.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
});
const FormHelperApp = () => null;
const exports = {};

vm.runInNewContext(outputText, {
  exports,
  require(name) {
    if (name === "@/components/form-helper/form-helper-app") return { FormHelperApp };
    if (name === "react/jsx-runtime") return jsx;
    assert.fail(`Unexpected import: ${name}`);
  },
}, { filename: "demo/page.tsx" });

test("/demo renders the main app in demo mode", () => {
  const tree = exports.default();
  assert.equal(tree.type, FormHelperApp);
  assert.equal(tree.props.demoMode, true);
});
