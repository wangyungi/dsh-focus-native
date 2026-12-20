import test from "node:test";
import assert from "node:assert/strict";

import {
  PHASES,
  PHASE_ORDER,
  focusToolsForPhase,
  matchesTool,
  resolvePhase,
} from "../phases.js";
import {
  acceptanceIds,
  evidenceStatus,
  formatContract,
  mergeEvidence,
  normalizeContract,
} from "../contract.js";
import {
  OUTPUT_SCHEMA,
  validateOutput,
  validateSchema,
} from "../output_guard.js";
import {
  FOCUS_PRESETS,
  PRESET_ORDER,
  buildPresetContract,
  buildPresetGoal,
  customItems,
  recommendedLabel,
  resolvePreset,
  stripRecommendation,
} from "../templates.js";

const sampleContract = () => ({
  goal: "  修复\n登录超时  ",
  constraints: ["只改后端", " 不加依赖 "],
  acceptance: ["超时用例通过", "回归测试通过"],
  out_of_scope: ["不改前端"],
});

test("contract normalization, IDs and compact rendering", () => {
  const contract = normalizeContract(sampleContract());
  assert.equal(contract.goal, "修复 登录超时");
  assert.deepEqual(contract.constraints, ["只改后端", "不加依赖"]);
  assert.deepEqual(acceptanceIds(contract), ["A1", "A2"]);
  assert.equal(
    formatContract(contract),
    "目标: 修复 登录超时\n" +
      "约束: [C1] 只改后端; [C2] 不加依赖\n" +
      "验收: [A1] 超时用例通过; [A2] 回归测试通过\n" +
      "不做: [O1] 不改前端",
  );
  const minimal = normalizeContract({ goal: "目标", constraints: [], acceptance: ["完成"] });
  assert.equal(formatContract(minimal), "目标: 目标\n验收: [A1] 完成");
});

test("contract normalization rejects malformed, duplicated and oversized fields", () => {
  assert.throws(() => normalizeContract(null), /对象/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), extra: true }), /未知字段/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), goal: " " }), /goal/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), goal: "x".repeat(301) }), /300/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), acceptance: [] }), /至少/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), acceptance: ["a", "a"] }), /重复/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), constraints: "not-array" }), /数组/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), constraints: ["x".repeat(241)] }), /240/u);
  assert.throws(() => normalizeContract({ ...sampleContract(), constraints: Array(13).fill("x").map((v, i) => `${v}${i}`) }), /最多/u);
});

test("evidence accepts object or array form, merges and reports missing IDs", () => {
  const contract = normalizeContract(sampleContract());
  let evidence = mergeEvidence(contract, {}, { A1: "测试日志 #1" });
  assert.deepEqual(evidenceStatus(contract, evidence), { pass: false, checked: 1, total: 2, missing: ["A2"] });
  evidence = mergeEvidence(contract, evidence, [{ id: "A2", proof: "  回归日志 #2  " }]);
  assert.equal(evidence.A2, "回归日志 #2");
  assert.equal(evidenceStatus(contract, evidence).pass, true);
  evidence = mergeEvidence(contract, evidence, { A1: "更新后的证据" });
  assert.equal(evidence.A1, "更新后的证据");
  assert.equal(evidence.A2, "回归日志 #2");
  assert.throws(() => mergeEvidence(contract, evidence, { A3: "extra" }), /未知验收编号/u);
  assert.throws(() => mergeEvidence(contract, evidence, { A1: " " }), /不能为空/u);
  assert.throws(() => mergeEvidence(contract, evidence, [{ id: "A1", proof: "x", extra: 1 }]), /未知字段/u);
  assert.throws(() => mergeEvidence(contract, evidence, { A1: "x".repeat(1001) }), /1000/u);
  assert.throws(() => mergeEvidence(contract, evidence, "bad"), /evidence/u);
});

test("phase allowlists are deliberately strict", () => {
  assert.deepEqual(PHASE_ORDER, ["plan", "execute", "verify", "answer"]);
  assert.equal(matchesTool("pwsh", PHASES.plan.allow), false);
  assert.equal(matchesTool("write", PHASES.plan.allow), false);
  assert.equal(matchesTool("read", PHASES.plan.allow), true);
  assert.equal(matchesTool("write", PHASES.execute.allow), true);
  assert.equal(matchesTool("pwsh", PHASES.verify.allow), false);
  assert.equal(matchesTool("write", PHASES.verify.allow), false);
  assert.equal(matchesTool("read", PHASES.verify.allow), true);
  assert.deepEqual(PHASES.answer.allow, []);
  assert.equal(matchesTool("anything", PHASES.answer.allow), false);
  for (const phase of PHASE_ORDER) {
    assert.equal(matchesTool("focus_request_step", PHASES[phase].focusTools), true);
    assert.ok(PHASES[phase].label && PHASES[phase].summary);
  }
  assert.deepEqual(focusToolsForPhase("execute"), ["focus_check", "focus_request_step"]);
  assert.throws(() => resolvePhase("deploy"), /未知阶段/u);
});

test("wildcard matcher understands only exact names and star patterns", () => {
  assert.equal(matchesTool("terminal_send", ["terminal_*"]), true);
  assert.equal(matchesTool("terminal", ["terminal_*"]), false);
  assert.equal(matchesTool("xterminal_send", ["terminal_*"]), false);
  assert.equal(matchesTool("a.b+c", ["a.b+c"]), true);
  assert.equal(matchesTool("axb+c", ["a.b+c"]), false);
});

const raw = (data) => JSON.stringify(data);
const validData = () => ({ answer: "完成。", citations: ["README.md#使用"], confidence: 0.9 });

test("strict output validation accepts only the final schema", () => {
  assert.deepEqual(validateOutput(raw(validData())), { valid: true });
  const withoutCitations = validData();
  withoutCitations.citations = [];
  assert.deepEqual(validateOutput(raw(withoutCitations)), { valid: true });
  for (const [field, value, pattern] of [
    ["answer", 3, /expected string/u],
    ["answer", "", /at least 1/u],
    ["answer", " " , /must not be blank/u],
    ["answer", "x".repeat(1201), /at most 1200/u],
    ["citations", "not an array", /expected array/u],
    ["citations", [" "], /must not be blank/u],
    ["citations", ["x".repeat(501)], /at most 500/u],
    ["citations", Array(21).fill("x"), /at most 20/u],
    ["confidence", true, /expected number/u],
    ["confidence", "high", /expected number/u],
    ["confidence", 1.01, />= 0|<= 1/u],
    ["confidence", -0.01, /<= 1|>= 0/u],
  ]) {
    const data = validData();
    data[field] = value;
    const result = validateOutput(raw(data));
    assert.equal(result.valid, false, `${field}=${String(value).slice(0, 12)}`);
    assert.ok(result.errors.some((error) => pattern.test(error)), result.errors.join(" | "));
  }
  const missing = validData();
  delete missing.confidence;
  assert.ok(validateOutput(raw(missing)).errors.some((error) => /missing required property/u.test(error)));
  assert.ok(validateOutput(raw({ ...validData(), extra: 1 })).errors.some((error) => /unexpected property/u.test(error)));
  assert.equal(validateOutput(raw([])).valid, false);
  assert.equal(validateOutput('{"answer":"x"').valid, false);
  assert.equal(validateOutput("```json\n" + raw(validData()) + "\n```").valid, false);
  assert.equal(validateOutput({ answer: "x", citations: [], confidence: 1 }).valid, false);
});

test("schema validator handles the keyword subset used by the plugin", () => {
  assert.deepEqual(validateSchema(["a"], { type: "array", minItems: 1, maxItems: 2, items: { type: "string", enum: ["a", "b"] } }), []);
  assert.ok(validateSchema(["c"], { type: "array", items: { type: "string", enum: ["a", "b"] } })[0].includes("must be one of"));
  assert.ok(validateSchema(1.5, { type: "integer" }).length > 0);
  assert.deepEqual(validateSchema(1.5, { type: "number" }), []);
  assert.ok(validateSchema(true, { type: "number" }).length > 0);
  assert.equal(OUTPUT_SCHEMA.required.length, 3);
});

test("task templates provide concrete, normalized goal/constraints/acceptance/out-of-scope", () => {
  assert.deepEqual(PRESET_ORDER, ["docs", "code", "bugfix", "research"]);
  for (const id of PRESET_ORDER) {
    const preset = FOCUS_PRESETS[id];
    assert.ok(preset.label && preset.description);
    assert.ok(preset.goalTemplate.includes("{task}"));
    assert.ok(preset.constraints.length >= 3);
    assert.ok(preset.acceptance.length >= 3);
    assert.ok(preset.outOfScope.length >= 2);
    const contract = buildPresetContract(id, "一个具体任务");
    assert.ok(contract.goal.includes("一个具体任务"));
    assert.ok(!contract.goal.includes("{task}"));
    assert.deepEqual(contract.constraints, preset.constraints);
    assert.deepEqual(contract.acceptance, preset.acceptance);
    assert.deepEqual(contract.out_of_scope, preset.outOfScope);
    assert.equal(formatContract(contract).includes("[A1]"), true);
  }
  assert.match(buildPresetGoal("docs", "写部署教程"), /写部署教程/u);
  assert.equal(buildPresetGoal("docs", "写部署教程"), FOCUS_PRESETS.docs.goalTemplate.replace("{task}", "写部署教程"));
});

test("template aliases, recommended markers and custom checklist lines", () => {
  assert.equal(resolvePreset("doc").id, "docs");
  assert.equal(resolvePreset(" bug ").id, "bugfix");
  assert.equal(resolvePreset("FEATURE").id, "code");
  assert.throws(() => resolvePreset("deploy"), /未知模板/u);
  assert.throws(() => buildPresetContract("docs", "   "), /任务说明/u);
  assert.equal(recommendedLabel("验收通过"), "验收通过（推荐）");
  for (const label of ["验收通过（推荐）", "验收通过 (Recommended)", "验收通过(recommended)", "验收通过"]) {
    assert.equal(stripRecommendation(label), "验收通过");
  }
  assert.deepEqual(customItems("  第一条 \n\n第二条\r\n"), ["第一条", "第二条"]);
  assert.deepEqual(customItems(undefined), []);
});

test("preset overrides replace defaults and explicit empty arrays win", () => {
  const custom = buildPresetContract("code", "实现导出", {
    constraints: ["只做一个模块"],
    acceptance: ["导出文件内容正确"],
    out_of_scope: [],
  });
  assert.equal(custom.goal, "完成「实现导出」的代码实现与验证，交付可运行、可复核的改动。");
  assert.deepEqual(custom.constraints, ["只做一个模块"]);
  assert.deepEqual(custom.acceptance, ["导出文件内容正确"]);
  assert.deepEqual(custom.out_of_scope, []);
  assert.throws(() => buildPresetContract("code", "实现导出", { acceptance: [] }), /至少需要一项/u);
});
