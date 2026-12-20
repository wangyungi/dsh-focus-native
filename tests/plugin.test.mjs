import test from "node:test";
import assert from "node:assert/strict";

import { createHarness, AGENT_QUESTIONS as Q } from "./mock-dsh.mjs";
import { formatContract, normalizeContract } from "../contract.js";
import {
  FOCUS_PRESETS,
  buildPresetContract,
  recommendedLabel,
} from "../templates.js";

const { apply, inject } = await import("../index.js");

const contractInput = () => ({
  goal: "为原生专注插件验证强制限制",
  constraints: ["只改工作区插件文件"],
  acceptance: ["plan 禁止写入和 shell", "answer 前证据齐全", "关闭后恢复工具"],
  out_of_scope: ["修改全局 DSH 源码"],
});

function activeHarness() {
  const h = createHarness();
  const main = h.addAgent({ id: "main" });
  apply(h.ctx);
  return { h, main };
}

async function startByCommand(h, main) {
  const result = await h.command(main, `start ${JSON.stringify(contractInput())}`);
  assert.equal(result.kind, "success", result.text);
  return result;
}

test("plugin exports the expected inject list and initializes live/new Agents inactive", () => {
  assert.deepEqual(inject, ["tools", "systemPrompt", "agents"]);
  const h = createHarness();
  const main = h.addAgent({ id: "main" });
  const child = h.addAgent({ id: "child", origin: "subagent" });
  apply(h.ctx);

  const second = h.addAgent({ id: "second" });
  h.emit("agent/created", { agent: second, source: "startup" });
  const secondChild = h.addAgent({ id: "second-child", origin: "subagent" });
  h.emit("agent/created", { agent: secondChild, source: "startup" });

  assert.ok(h.visibleNames(main).includes("focus_propose"));
  assert.ok(h.visibleNames(second).includes("focus_propose"));
  assert.ok(!h.visibleNames(main).includes("focus_check"));
  assert.ok(!h.visibleNames(child).includes("focus_propose"));
  assert.ok(!h.visibleNames(secondChild).includes("focus_propose"));
  assert.equal(h.visibleNames(child).some((name) => name.startsWith("focus_")), false);
  assert.equal(h.restrictions.size, 0);
  assert.equal(h.guards.size, 0);
  assert.equal(h.prompt(main), "");
  assert.equal(h.prompt(second), "");
  assert.equal(h.questions.length, 0);
});

test("focus_propose requires user approval, injects contract, and enforces plan restrictions", async () => {
  const { h, main } = activeHarness();
  const child = h.addAgent({ id: "child", origin: "subagent" });
  h.emit("agent/created", { agent: child, source: "startup" });

  h.setUserQuestions(false);
  await assert.rejects(h.call(main, "focus_propose", contractInput()), /交互式用户确认通道/u);
  assert.ok(h.visibleNames(main).includes("focus_propose"));
  assert.ok(!h.visibleNames(main).includes("focus_request_step"));
  assert.equal((await h.call(child, "focus_propose", contractInput())).missing, true);
  assert.equal(h.restrictions.size, 0);

  h.setUserQuestions(true);
  h.queueAnswer(Q.start, Q.approveStart);
  const started = await h.call(main, "focus_propose", contractInput());
  assert.equal(started.ok, true);
  assert.equal(started.value.started, true);
  assert.equal(started.value.phase, "plan");
  assert.deepEqual(started.value.acceptance_ids, ["A1", "A2", "A3"]);
  assert.equal(h.questions.length, 1);
  const question = h.questions[0];
  assert.equal(question.agent, main);
  assert.equal(question.questions[0].id, Q.start);
  assert.equal(question.questions[0].options[0].label, Q.approveStart);
  assert.ok(question.questions[0].detail.includes("plan（只读规划）"));
  assert.ok(question.questions[0].detail.includes("A1"));

  const names = h.visibleNames(main);
  assert.ok(names.includes("read"));
  assert.ok(names.includes("grep"));
  assert.ok(names.includes("focus_request_step"));
  assert.ok(names.includes("ask_user_question"));
  for (const denied of [
    "write",
    "edit",
    "apply_patch",
    "pwsh",
    "cua_run_code",
    "plugin_manager",
    "schedule_create",
    "subagent",
    "workflow",
    "focus_propose",
    "focus_check",
    "focus_validate_output",
  ]) {
    assert.ok(!names.includes(denied), `${denied} must be hidden in plan`);
  }
  assert.equal(h.restrictions.get(main).length, 1);
  assert.equal(h.guards.get(main).length, 1);

  const prompt = h.prompt(main);
  assert.match(prompt, /FOCUS 原生强制模式/u);
  assert.ok(prompt.includes("目标: 为原生专注插件验证强制限制"));
  assert.ok(prompt.includes("[A1] plan 禁止写入和 shell"));
  assert.ok(prompt.includes("[O1] 修改全局 DSH 源码"));
  assert.ok(prompt.includes("当前阶段: plan（规划）"));
  assert.ok(prompt.includes("验收证据: 0/3"));
  assert.equal(h.prompt(child), "");

  const blocked = await h.call(main, "write", { path: "x", content: "not allowed" });
  assert.equal(blocked.blocked, true);
  assert.match(blocked.reason, /Focus guard/u);
  assert.match(blocked.reason, /plan/u);
  assert.equal(h.executed.some((entry) => entry.name === "write"), false);

  // An Agent-scoped tool remains visible because DSH restrictions mask only
  // inherited tools. The synchronous guard must still reject the call.
  h.addOwnTool(main, { name: "write", execute: async () => ({ own: true }) });
  assert.ok(h.visibleNames(main).includes("write"));
  const ownBlocked = await h.call(main, "write", {});
  assert.equal(ownBlocked.blocked, true);
  assert.match(ownBlocked.reason, /Focus guard/u);

  const checkBlocked = await h.call(main, "focus_check", { evidence: { A1: "x" } });
  assert.equal(checkBlocked.blocked, true);
  assert.match(checkBlocked.reason, /focus_check/u);

  // focus_request_step is the one active control tool, and it asks the user.
  h.queueAnswer(Q.step, Q.keepStep);
  await assert.rejects(
    h.call(main, "focus_request_step", { phase: "execute", reason: "开始实现" }),
    /用户未批准切换/u,
  );
  assert.ok(h.visibleNames(main).includes("read"));
  assert.ok(!h.visibleNames(main).includes("focus_check"));
  assert.equal((await h.call(main, "write", {})).blocked, true);
});

test("approved transitions update restrictions immediately; stale calls are denied", async () => {
  const { h, main } = activeHarness();
  await startByCommand(h, main);

  h.queueAnswer(Q.step, Q.approveStep);
  const toExecute = await h.call(main, "focus_request_step", {
    phase: "execute",
    reason: "开始实现并运行测试",
  });
  assert.equal(toExecute.ok, true);
  assert.deepEqual(toExecute.value, {
    changed: true,
    phase: "execute",
    message: "用户已批准，Focus 阶段切换为 execute；工具限制已重新应用。",
  });
  let names = h.visibleNames(main);
  for (const allowed of [
    "write",
    "edit",
    "apply_patch",
    "pwsh",
    "cua_run_code",
    "job_output",
    "terminal_send",
    "focus_check",
    "focus_request_step",
  ]) {
    assert.ok(names.includes(allowed), `${allowed} should be visible in execute`);
  }
  for (const denied of [
    "plugin_manager",
    "dsh_mcp_pro",
    "schedule_create",
    "subagent",
    "workflow",
    "send_message",
    "focus_validate_output",
    "focus_propose",
  ]) {
    assert.ok(!names.includes(denied), `${denied} should be hidden in execute`);
  }
  assert.match(h.prompt(main), /当前阶段: execute（执行）/u);
  const allowedWrite = await h.call(main, "write", { path: "temp.txt" });
  assert.equal(allowedWrite.ok, true);
  assert.equal(h.executed.at(-1).name, "write");

  h.queueAnswer(Q.step, Q.keepStep);
  await assert.rejects(
    h.call(main, "focus_request_step", { phase: "verify", reason: "准备验证" }),
    /用户未批准切换/u,
  );
  assert.match(h.prompt(main), /当前阶段: execute/u);
  assert.ok(h.visibleNames(main).includes("write"));

  const toVerify = await h.command(main, "step verify");
  assert.equal(toVerify.kind, "success", toVerify.text);
  names = h.visibleNames(main);
  for (const allowed of ["read", "grep", "job_output", "focus_check", "focus_validate_output", "focus_request_step"]) {
    assert.ok(names.includes(allowed), `${allowed} should be visible in verify`);
  }
  for (const denied of ["write", "edit", "apply_patch", "pwsh", "cua_run_code", "terminal_open", "focus_propose"]) {
    assert.ok(!names.includes(denied), `${denied} should be hidden in verify`);
  }
  assert.match(h.prompt(main), /当前阶段: verify（验证）/u);
  const staleShell = await h.call(main, "pwsh", { description: "run tests" });
  assert.equal(staleShell.blocked, true);
  assert.match(staleShell.reason, /verify/u);
  assert.equal(h.executed.some((entry) => entry.name === "pwsh"), false);

  const beforeQuestions = h.questions.length;
  await assert.rejects(
    h.call(main, "focus_request_step", { phase: "answer", reason: "准备交付" }),
    /缺少 A1, A2, A3 的证据/u,
  );
  assert.equal(h.questions.length, beforeQuestions);

  const partial = await h.call(main, "focus_check", { evidence: { A1: "手写测试输出" } });
  assert.deepEqual(partial.value, {
    pass: false,
    checked: 1,
    total: 3,
    missing: ["A2", "A3"],
    phase: "verify",
  });
  const firstValid = await h.call(main, "focus_validate_output", {
    output: '{"answer":"完成","citations":[],"confidence":1}',
  });
  assert.deepEqual(firstValid.value, { valid: true });
  const invalid = await h.call(main, "focus_validate_output", {
    output: '{"answer":"完成","citations":[],"confidence":1,"extra":true}',
  });
  assert.equal(invalid.value.valid, false);
  assert.ok(invalid.value.errors.some((error) => /extra/u.test(error)));

  const complete = await h.call(main, "focus_check", {
    evidence: [
      { id: "A2", proof: "证据：A1 的手写记录与命令输出一致" },
      { id: "A3", proof: "关闭测试稍后执行" },
    ],
  });
  assert.equal(complete.value.pass, true);
  assert.deepEqual(complete.value.missing, []);
  assert.equal(complete.value.checked, 3);
  assert.ok(!Object.hasOwn(complete.value, "kind")); // native result carries only the typed fields
  assert.match(h.prompt(main), /验收证据: 3\/3/u);

  h.queueAnswer(Q.step, Q.approveStep);
  const toAnswer = await h.call(main, "focus_request_step", {
    phase: "answer",
    reason: "证据已齐全",
  });
  assert.equal(toAnswer.value.changed, true);
  assert.equal(toAnswer.value.phase, "answer");
  assert.deepEqual(
    h.visibleNames(main).filter((name) => !name.startsWith("focus_")).sort(),
    [],
  );
  assert.deepEqual(
    h.visibleNames(main).filter((name) => name.startsWith("focus_")).sort(),
    ["focus_request_step", "focus_validate_output"],
  );
  assert.match(h.prompt(main), /当前阶段: answer（交付）/u);
  const readBlocked = await h.call(main, "read", { file_path: "x" });
  assert.equal(readBlocked.blocked, true);
  assert.match(readBlocked.reason, /answer/u);

  h.queueAnswer(Q.step, Q.approveStep);
  const back = await h.call(main, "focus_request_step", {
    phase: "execute",
    reason: "需要返工",
  });
  assert.equal(back.value.phase, "execute");
  assert.match(h.prompt(main), /验收证据: 0\/3/u);
  const answerDenied = await h.command(main, "step answer");
  assert.equal(answerDenied.kind, "error");
  assert.match(answerDenied.text, /缺少|不能进入 answer/u);
  assert.match(h.prompt(main), /当前阶段: execute/u);
});

test("inactive commands, invalid input, user dismissal and cancellation fail closed", async () => {
  const { h, main } = activeHarness();
  assert.match((await h.command(main, "status")).text, /未启用/u);
  assert.match((await h.command(main, "help")).text, /focus_propose/u);
  assert.equal((await h.command(main, "off")).kind, "success");
  assert.equal((await h.command(main, "refresh")).kind, "error");
  assert.equal((await h.command(main, "step execute")).kind, "error");
  assert.match((await h.command(main, "start {not-json")).text, /有效的契约 JSON/u);
  assert.match((await h.command(main, "start {\"goal\":\"x\"}")).text, /constraints|acceptance/u);
  assert.equal(h.restrictions.size, 0);

  h.setUserQuestions(false);
  await assert.rejects(
    h.call(main, "focus_propose", contractInput()),
    /交互式用户确认通道/u,
  );
  assert.equal(h.restrictions.size, 0);
  h.setUserQuestions(true);

  h.queueAnswer(Q.start, Q.cancelStart);
  await assert.rejects(h.call(main, "focus_propose", contractInput()), /用户取消或未批准/u);
  assert.equal(h.restrictions.size, 0);
  assert.equal(h.prompt(main), "");

  h.queueError(Object.assign(new Error("dismissed"), { code: "ASK_CANCELLED" }));
  const dismissed = await h.call(main, "focus_propose", contractInput());
  assert.equal(dismissed.value.started, false);
  assert.equal(dismissed.value.phase, "inactive");
  assert.equal(h.concludedTurns, 1);
  assert.equal(h.restrictions.size, 0);

  await startByCommand(h, main);
  assert.match((await h.command(main, "status")).text, /Focus 原生强制模式：已启用/u);
  assert.match((await h.command(main, "refresh")).text, /Focus 原生强制模式：已启用/u);
  assert.match((await h.command(main, "bogus")).text, /未知的 \/focus 参数/u);
  assert.match((await h.command(main, "step bogus")).text, /未知阶段/u);

  h.queueError(Object.assign(new Error("dismissed"), { code: "ASK_CANCELLED" }));
  const dismissedStep = await h.call(main, "focus_request_step", {
    phase: "execute",
    reason: "开始实现",
  });
  assert.deepEqual(dismissedStep.value, {
    changed: false,
    phase: "plan",
    message: "用户关闭了确认窗口，仍处于 plan。",
  });
  assert.equal(h.concludedTurns, 2);
  assert.match(h.prompt(main), /当前阶段: plan/u);

  assert.deepEqual(
    await h.call(main, "focus_request_step", { phase: "plan", reason: "重复" }),
    { ok: true, value: { changed: false, phase: "plan", message: "已经处于 plan 阶段。" } },
  );
});

test("multiple root Agents stay isolated; subagents get no control tools", async () => {
  const { h, main } = activeHarness();
  const other = h.addAgent({ id: "other" });
  h.emit("agent/created", { agent: other, source: "startup" });
  await startByCommand(h, main);

  assert.match(h.prompt(main), /FOCUS 原生强制模式/u);
  assert.equal(h.prompt(other), "");
  assert.ok(h.visibleNames(other).includes("focus_propose"));
  assert.ok(h.visibleNames(other).includes("write"));
  assert.ok(!h.visibleNames(other).includes("focus_request_step"));
  assert.equal(h.restrictions.get(other), undefined);
  assert.equal(h.guards.get(other), undefined);

  const child = h.addAgent({ id: "child", origin: "subagent" });
  h.emit("agent/created", { agent: child, source: "startup" });
  const childNames = h.visibleNames(child);
  assert.equal(childNames.some((name) => name.startsWith("focus_")), false);
  assert.ok(childNames.includes("write"));
  assert.equal(h.prompt(child), "");
});

test("off and plugin/agent disposal lift restrictions and guards", async () => {
  const { h, main } = activeHarness();
  await startByCommand(h, main);

  const off = await h.command(main, "off");
  assert.equal(off.kind, "success");
  assert.match(off.text, /已关闭/u);
  assert.ok(h.visibleNames(main).includes("write"));
  assert.ok(h.visibleNames(main).includes("focus_propose"));
  assert.equal(h.restrictions.get(main).length, 0);
  assert.equal(h.guards.get(main).length, 0);
  assert.equal(h.prompt(main), "");
  const afterOff = await h.call(main, "write", { path: "after-off" });
  assert.equal(afterOff.ok, true);
  assert.equal(h.executed.at(-1).name, "write");

  await startByCommand(h, main);
  const second = h.addAgent({ id: "second" });
  h.emit("agent/created", { agent: second, source: "startup" });
  await startByCommand(h, second);
  h.emit("agent/disposed", { agent: main });
  assert.equal(h.restrictions.get(main).length, 0);
  assert.equal(h.guards.get(main).length, 0);
  assert.equal(h.guards.get(second).length, 1);
  assert.match(h.prompt(second), /FOCUS 原生强制模式/u);

  h.dispose();
  assert.equal(h.guards.get(second).length, 0);
  assert.equal(h.restrictions.get(second).length, 0);
  assert.equal(h.prompt(second), "");
  assert.equal(h.visibleNames(second).includes("focus_propose"), false);
  assert.equal((await h.call(second, "read", { file_path: "x" })).ok, true);
});

test("pure contract formatting is the same source used by the prompt", async () => {
  const { h, main } = activeHarness();
  await startByCommand(h, main);
  const contract = normalizeContract(contractInput());
  assert.ok(h.prompt(main).includes(formatContract(contract)));
});

test("direct /focus docs starts with template defaults and no extra prompts", async () => {
  const { h, main } = activeHarness();
  const started = await h.command(main, "docs 写部署说明");
  assert.equal(started.kind, "success", started.text);
  assert.equal(h.questions.length, 0);
  const contract = buildPresetContract("docs", "写部署说明");
  assert.ok(h.prompt(main).includes(formatContract(contract)));
  assert.match(h.prompt(main), /目标: 完成「写部署说明」的文档写作并自检/u);
  for (const item of [...contract.constraints, ...contract.acceptance, ...contract.out_of_scope]) {
    assert.ok(h.prompt(main).includes(item), `prompt should contain template item: ${item}`);
  }
  assert.ok(h.visibleNames(main).includes("read"));
  assert.ok(!h.visibleNames(main).includes("write"));
  assert.equal(h.restrictions.get(main).length, 1);
  assert.equal(h.guards.get(main).length, 1);

  assert.equal((await h.command(main, "off")).kind, "success");
  const missingTask = await h.command(main, "code");
  assert.equal(missingTask.kind, "error");
  assert.match(missingTask.text, /用法：\/focus code <任务说明>/u);
  assert.equal(h.prompt(main), "");
  assert.ok(h.visibleNames(main).includes("focus_propose"));
});

test("/focus new shows template type, then multi-select checklist with custom lines", async () => {
  const { h, main } = activeHarness();
  h.queueAnswers({
    answers: [{ id: "focus-template-type", selected: ["写文档"] }],
  });
  const chosenConstraint = FOCUS_PRESETS.docs.constraints[1];
  const chosenAcceptance = FOCUS_PRESETS.docs.acceptance[0];
  h.queueAnswers({
    answers: [
      {
        id: "focus-template-constraints",
        selected: [chosenConstraint],
        custom: "补充约束甲\n补充约束乙",
      },
      {
        id: "focus-template-acceptance",
        selected: [chosenAcceptance],
        custom: "补充验收丙",
      },
      {
        id: "focus-template-out-of-scope",
        selected: [],
        custom: "不做：发布到外部站点",
      },
    ],
  });
  const result = await h.command(main, "new 给项目写贡献指南");
  assert.equal(result.kind, "success", result.text);
  assert.equal(h.questions.length, 2);
  const typeQuestion = h.questions[0].questions[0];
  assert.equal(typeQuestion.id, "focus-template-type");
  assert.equal(typeQuestion.options[0].label, recommendedLabel("写文档"));
  assert.ok(typeQuestion.options[0].description);
  assert.ok(typeQuestion.options.every((option) => option.label.includes("写文档") || option.label.includes("写代码") || option.label.includes("修 Bug") || option.label.includes("调研评估")));

  const checklist = h.questions[1].questions;
  assert.deepEqual(checklist.map((question) => question.id), [
    "focus-template-constraints",
    "focus-template-acceptance",
    "focus-template-out-of-scope",
  ]);
  for (const question of checklist) {
    assert.equal(question.multiSelect, true);
    assert.ok(question.options.length >= 2);
    assert.ok(question.options.every((option) => option.label.endsWith("（推荐）")));
    assert.ok(question.detail.includes("目标："));
  }
  const expected = buildPresetContract("docs", "给项目写贡献指南", {
    constraints: [chosenConstraint, "补充约束甲", "补充约束乙"],
    acceptance: [chosenAcceptance, "补充验收丙"],
    out_of_scope: ["不做：发布到外部站点"],
  });
  const prompt = h.prompt(main);
  assert.ok(prompt.includes(formatContract(expected)));
  assert.ok(!prompt.includes("只改与任务相关的文档，不重构无关内容"));
  assert.ok(!prompt.includes(FOCUS_PRESETS.docs.acceptance[1]));
  assert.ok(!prompt.includes("不擅自发布、推送或部署"));
  assert.ok(h.visibleNames(main).includes("read"));
  assert.ok(!h.visibleNames(main).includes("write"));
});

test("/focus new without task text uses the text field and accepts all recommended defaults", async () => {
  const { h, main } = activeHarness();
  h.queueAnswers({
    answers: [
      { id: "focus-template-type", selected: ["写代码"] },
      { id: "focus-template-task", selected: [], custom: "实现 CSV 导出" },
    ],
  });
  h.queueAnswers({
    answers: [
      { id: "focus-template-constraints", selected: FOCUS_PRESETS.code.constraints },
      { id: "focus-template-acceptance", selected: FOCUS_PRESETS.code.acceptance },
      { id: "focus-template-out-of-scope", selected: FOCUS_PRESETS.code.outOfScope },
    ],
  });
  const result = await h.command(main, "new");
  assert.equal(result.kind, "success", result.text);
  assert.equal(h.questions.length, 2);
  const first = h.questions[0].questions;
  assert.equal(first.length, 2);
  assert.equal(first[1].id, "focus-template-task");
  assert.equal(first[1].options, undefined);
  assert.ok(first[1].detail.includes("README"));
  const expected = buildPresetContract("code", "实现 CSV 导出");
  assert.ok(h.prompt(main).includes(formatContract(expected)));
  assert.match(h.prompt(main), /当前阶段: plan/u);
});

test("focus_propose(preset+task) offers use-all and per-item checkboxes", async () => {
  const defaults = activeHarness();
  defaults.h.queueAnswers({
    answers: [{ id: "focus-start", selected: ["使用这些建议并开始"] }],
  });
  const used = await defaults.h.call(defaults.main, "focus_propose", {
    preset: "code",
    task: "实现 CSV 导出",
  });
  assert.equal(used.ok, true);
  assert.equal(used.value.started, true);
  assert.equal(defaults.h.questions.length, 1);
  const offer = defaults.h.questions[0].questions[0];
  assert.equal(offer.options.length, 3);
  assert.equal(offer.options[0].label, recommendedLabel("使用这些建议并开始"));
  assert.equal(offer.options[1].label, "逐项勾选");
  assert.equal(offer.options[2].label, "取消");
  assert.match(offer.header, /写代码/u);
  assert.ok(offer.detail.includes("验收: [A1] 任务要求的功能或接口已实现并可运行"));
  assert.ok(defaults.h.prompt(defaults.main).includes(formatContract(buildPresetContract("code", "实现 CSV 导出"))));

  const customized = activeHarness();
  customized.h.queueAnswers({
    answers: [{ id: "focus-start", selected: ["逐项勾选"] }],
  });
  customized.h.queueAnswers({
    answers: [
      { id: "focus-template-constraints", selected: [FOCUS_PRESETS.bugfix.constraints[1]], custom: "补充：不升级框架" },
      {
        id: "focus-template-acceptance",
        selected: [FOCUS_PRESETS.bugfix.acceptance[0], FOCUS_PRESETS.bugfix.acceptance[2]],
        custom: "",
      },
      { id: "focus-template-out-of-scope", selected: [FOCUS_PRESETS.bugfix.outOfScope[0]], custom: "不做：修改数据库" },
    ],
  });
  const checked = await customized.h.call(customized.main, "focus_propose", {
    preset: "bugfix",
    task: "修复登录超时",
  });
  assert.equal(checked.ok, true);
  assert.equal(checked.value.started, true);
  assert.equal(customized.h.questions.length, 2);
  const checkQuestions = customized.h.questions[1].questions;
  assert.equal(checkQuestions.length, 3);
  assert.ok(checkQuestions.every((question) => question.multiSelect === true));
  assert.ok(checkQuestions.every((question) => question.options.every((option) => option.label.endsWith("（推荐）"))));
  const expected = buildPresetContract("bugfix", "修复登录超时", {
    constraints: [FOCUS_PRESETS.bugfix.constraints[1], "补充：不升级框架"],
    acceptance: [FOCUS_PRESETS.bugfix.acceptance[0], FOCUS_PRESETS.bugfix.acceptance[2]],
    out_of_scope: [FOCUS_PRESETS.bugfix.outOfScope[0], "不做：修改数据库"],
  });
  assert.ok(customized.h.prompt(customized.main).includes(formatContract(expected)));
  assert.match(checked.value.message, /修 Bug/u);
});

test("template proposal fails closed when task is missing or checklist is dismissed", async () => {
  const { h, main } = activeHarness();
  await assert.rejects(
    h.call(main, "focus_propose", { preset: "docs" }),
    /必须提供非空的 task/u,
  );
  assert.equal(h.questions.length, 0);
  assert.equal(h.restrictions.size, 0);
  await assert.rejects(
    h.call(main, "focus_propose", { preset: "docs", task: "写一篇教程", goal: "多余目标" }),
    /未知字段|goal/u,
  );
  assert.equal(h.restrictions.size, 0);

  h.queueAnswers({ answers: [{ id: "focus-start", selected: ["取消"] }] });
  await assert.rejects(
    h.call(main, "focus_propose", { preset: "research", task: "比较两种数据库" }),
    /用户取消或未批准/u,
  );
  assert.equal(h.prompt(main), "");

  h.queueAnswers({ answers: [{ id: "focus-start", selected: ["逐项勾选"] }] });
  h.queueError(Object.assign(new Error("dismissed"), { code: "ASK_CANCELLED" }));
  const dismissed = await h.call(main, "focus_propose", {
    preset: "research",
    task: "比较两种数据库",
  });
  assert.equal(dismissed.value.started, false);
  assert.equal(dismissed.value.phase, "inactive");
  assert.equal(h.concludedTurns, 1);
  assert.equal(h.restrictions.size, 0);
  assert.equal(h.prompt(main), "");
});
