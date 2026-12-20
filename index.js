/**
 * DSH native focus guard.
 *
 * Real enforcement lives in the Host:
 *   - agent.ctx.tools.restrict() removes disallowed inherited tool schemas;
 *   - agent.ctx.tools.guard() blocks every other call at execution time;
 *   - a dynamic systemPrompt section re-injects the per-Agent contract;
 *   - phase changes happen only through a user slash command or an explicit
 *     user approval of focus_request_step.
 *
 * Focus tools are registered directly on agent.ctx. DSH's restrict() masks only
 * inherited tools, so these control tools are not removed by our own mask. The
 * synchronous guard decides which subset is callable in each phase.
 *
 * The plugin deliberately has no imports outside its own package, so a local
 * DSH bundle can load it without bundling or copying DSH's internal packages.
 *
 * State is in-process, per live Agent, and intentionally not persisted. A DSH
 * restart, plugin reload, or Agent resume starts with focus mode inactive.
 */

import {
  FOCUS_TOOL_NAMES,
  PHASE_ORDER,
  PHASES,
  focusToolsForPhase,
  matchesTool,
  resolvePhase,
} from "./phases.js";
import {
  acceptanceIds,
  evidenceStatus,
  formatContract,
  mergeEvidence,
  normalizeContract,
} from "./contract.js";
import { validateOutput } from "./output_guard.js";
import {
  FOCUS_PRESETS,
  PRESET_ALIASES,
  PRESET_ORDER,
  buildPresetContract,
  customItems,
  recommendedLabel,
  resolvePreset,
  stripRecommendation,
} from "./templates.js";

export const inject = ["tools", "systemPrompt", "agents"];

const APPROVE_START = "开始专注";
const CANCEL_START = "取消";
const APPROVE_STEP = "批准切换";
const KEEP_STEP = "保持当前阶段";
const USE_PRESET = "使用这些建议并开始";
const CUSTOMIZE_PRESET = "逐项勾选";
const FOCUS_TOOL_SET = new Set(FOCUS_TOOL_NAMES);

const renderJson = (_args, value) => [{ type: "text", text: JSON.stringify(value) }];

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function isSubagent(agent) {
  return agent?.session?.header?.origin === "subagent";
}

function objectSchema(properties, required = []) {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

function stringArray() {
  return { type: "array", items: { type: "string" } };
}

export function apply(ctx) {
  /** @type {Map<object, any>} */
  const states = new Map();

  function safeWarn(message, error) {
    try {
      ctx.logger?.warn?.(`focus-native: ${message}: ${errorText(error)}`);
    } catch {
      // Logging must not break agent creation or cleanup.
    }
  }

  function getState(agent) {
    if (agent === undefined) return undefined;
    let state = states.get(agent);
    if (state === undefined) {
      initAgent(agent);
      state = states.get(agent);
    }
    return state;
  }

  function requireActive(agent) {
    const state = getState(agent);
    if (state === undefined || !state.active) {
      throw new Error("Focus 原生强制模式尚未启用。请先由用户运行 /focus start <JSON>，或让你调用 focus_propose 并等待用户批准。");
    }
    return state;
  }

  function disposeAgentTools(state) {
    const disposers = state.disposeTools.splice(0).reverse();
    for (const dispose of disposers) {
      try {
        dispose();
      } catch (error) {
        safeWarn("failed to unregister a focus tool", error);
      }
    }
    state.focusTools = new Set();
  }

  /**
   * Register focus tools directly in this Agent's scope. Own-scope
   * registrations stay callable through our inherited-tool restriction, and
   * the guard checks the exact set that is registered.
   */
  function replaceAgentTools(agent, state, names) {
    disposeAgentTools(state);
    for (const name of names) {
      const definition = TOOL_DEFINITIONS[name];
      if (definition === undefined) {
        disposeAgentTools(state);
        throw new Error(`内部错误：未定义的 Focus 工具 ${name}`);
      }
      try {
        const dispose = agent.ctx.tools.register(definition);
        state.disposeTools.push(dispose);
        state.focusTools.add(name);
      } catch (error) {
        disposeAgentTools(state);
        throw error;
      }
    }
  }

  function clearRules(state) {
    if (state.disposeRestriction !== undefined) {
      const dispose = state.disposeRestriction;
      state.disposeRestriction = undefined;
      try {
        dispose();
      } catch (error) {
        safeWarn("failed to lift a tool restriction", error);
      }
    }
    if (state.disposeGuard !== undefined) {
      const dispose = state.disposeGuard;
      state.disposeGuard = undefined;
      try {
        dispose();
      } catch (error) {
        safeWarn("failed to remove a tool guard", error);
      }
    }
  }

  function setInactiveTools(agent, state) {
    replaceAgentTools(agent, state, state.canStart ? ["focus_propose"] : []);
  }

  /**
   * Recompute the effective phase policy. During a phase change the guard
   * already reads state.phase; this function replaces the schema mask and the
   * Agent-scoped focus tools. It must be synchronous with no model step between
   * lifting the old mask and installing the new one.
   */
  function syncAgent(agent, state) {
    if (state.disposeRestriction !== undefined) {
      const dispose = state.disposeRestriction;
      state.disposeRestriction = undefined;
      dispose();
    }
    if (!state.active) {
      state.focusTools = new Set();
      state.visibleWork = [];
      setInactiveTools(agent, state);
      return;
    }
    const definition = resolvePhase(state.phase);
    replaceAgentTools(agent, state, focusToolsForPhase(state.phase));

    // Restrictions only mask inherited tools. A tool registered directly on
    // the Agent (for example an on-demand MCP tool loaded into that Agent) can
    // remain visible; the synchronous guard installed on activation still
    // rejects calls whose names do not match the current phase policy.
    const visible = ctx.tools.getAll(agent).map((tool) => tool.name);
    let unscopedNames;
    try {
      unscopedNames = new Set(ctx.tools.getAll().map((tool) => tool.name));
    } catch (error) {
      safeWarn("unscoped catalog unavailable; using inherited-visible names", error);
      unscopedNames = new Set(visible);
    }
    const visibleWork = visible.filter((name) => !FOCUS_TOOL_SET.has(name));
    // Agent-scoped registrations are not inherited and cannot be named in an
    // `allow` mask. Only inherited names enter the restriction's allow list.
    const inheritedAllowed = visibleWork.filter(
      (name) => unscopedNames.has(name) && matchesTool(name, definition.allow),
    );
    const dispose = agent.ctx.tools.restrict({ allow: inheritedAllowed });
    state.disposeRestriction = dispose;
    state.visibleWork = visibleWork.filter((name) => matchesTool(name, definition.allow));
  }

  function installGuard(agent, state) {
    if (state.disposeGuard !== undefined) return;
    state.disposeGuard = agent.ctx.tools.guard((exec) => {
      if (!state.active || exec.agent !== agent) return undefined;
      const name = exec.name;
      if (state.focusTools.has(name)) return undefined;
      let definition;
      try {
        definition = resolvePhase(state.phase);
      } catch (error) {
        return { reason: `Focus guard 状态异常：${errorText(error)}` };
      }
      if (matchesTool(name, definition.allow)) return undefined;
      const allowed = [...state.visibleWork, ...state.focusTools];
      return {
        reason:
          `Focus guard 已拒绝工具 "${name}"：当前为 ${state.phase}（${definition.label}）阶段。` +
          `允许的工具：${allowed.join(", ") || "无"}。` +
          "不要绕过此限制；需要其他工具时，请调用 focus_request_step 请求用户批准切换阶段。",
      };
    });
  }

  function resetToInactive(agent, state) {
    state.active = false;
    state.contract = undefined;
    state.phase = undefined;
    state.evidence = {};
    state.visibleWork = [];
    state.focusTools = new Set();
    clearRules(state);
    try {
      setInactiveTools(agent, state);
    } catch (error) {
      safeWarn("failed to restore the inactive tool set", error);
    }
  }

  function activate(agent, state, rawContract) {
    if (state.active) throw new Error("Focus 模式已经启用。若要更换契约，请先由用户运行 /focus off。");
    if (!state.canStart) throw new Error("子代理不能自行启动或更改 Focus 模式。");
    const contract = normalizeContract(rawContract);
    state.contract = contract;
    state.phase = "plan";
    state.evidence = {};
    state.active = true;
    try {
      installGuard(agent, state);
      syncAgent(agent, state);
    } catch (error) {
      resetToInactive(agent, state);
      throw new Error(`无法安装 Focus 工具限制，未启用：${errorText(error)}`);
    }
    return { contract, acceptanceIds: acceptanceIds(contract) };
  }

  function deactivate(agent, state) {
    if (!state.active) return false;
    resetToInactive(agent, state);
    return true;
  }

  function transitionPhase(agent, state, nextPhase) {
    resolvePhase(nextPhase);
    if (nextPhase === state.phase) return false;
    if (nextPhase === "answer") {
      const status = evidenceStatus(state.contract, state.evidence);
      if (!status.pass) {
        throw new Error(
          `不能进入 answer：还有 ${status.missing.length} 个验收项没有证据（${status.missing.join(", ")}）。` +
            "请先用 focus_check 提交证据；若你处于规划阶段，需先请求用户批准进入 execute/verify。",
        );
      }
    }
    const previous = {
      phase: state.phase,
      evidence: state.evidence,
      visibleWork: state.visibleWork,
      focusTools: state.focusTools,
    };
    state.phase = nextPhase;
    if (nextPhase === "plan" || nextPhase === "execute") state.evidence = {};
    try {
      syncAgent(agent, state);
    } catch (error) {
      state.phase = previous.phase;
      state.evidence = previous.evidence;
      state.visibleWork = previous.visibleWork;
      state.focusTools = previous.focusTools;
      try {
        syncAgent(agent, state);
      } catch (rollbackError) {
        safeWarn("failed to restore the previous phase after a sync error", rollbackError);
      }
      throw new Error(`无法切换阶段，仍保持 ${previous.phase}：${errorText(error)}`);
    }
    return true;
  }

  function formatPrompt(state) {
    const definition = PHASES[state.phase];
    const status = evidenceStatus(state.contract, state.evidence);
    const missing = status.missing.length > 0 ? `，缺 ${status.missing.join(", ")}` : "";
    return [
      "[FOCUS 原生强制模式 · 任务契约]",
      formatContract(state.contract),
      `当前阶段: ${state.phase}（${definition.label}）— ${definition.summary}`,
      "DSH 已按阶段强制限制工具；被拒绝时不要绕过。完成本阶段后，用 focus_request_step 请求用户批准切换；用户也可用 /focus step 切换，不能自行假定已经切换。",
      `验收证据: ${status.checked}/${status.total}${missing}。pass 是证据清单自检，不是独立核验；进入 answer 前必须齐全。`,
      "最终交付必须是严格 JSON：{\"answer\":string,\"citations\":string[],\"confidence\":0..1}，不要额外字段；在 verify/answer 阶段先用 focus_validate_output 校验。",
    ].join("\n");
  }

  function initAgent(agent) {
    if (states.has(agent)) return;
    const state = {
      agent,
      active: false,
      canStart: !isSubagent(agent),
      contract: undefined,
      phase: undefined,
      evidence: {},
      visibleWork: [],
      focusTools: new Set(),
      disposeTools: [],
      disposeRestriction: undefined,
      disposeGuard: undefined,
    };
    states.set(agent, state);
    try {
      setInactiveTools(agent, state);
    } catch (error) {
      safeWarn("failed to offer focus_propose", error);
    }
  }

  function optionQuestion(id, header, question, detail, approveLabel, rejectLabel, approveDescription, rejectDescription) {
    return {
      id,
      header,
      question,
      detail,
      options: [
        { label: approveLabel, description: approveDescription },
        { label: rejectLabel, description: rejectDescription },
      ],
    };
  }

  async function askQuestions(agent, signal, questions) {
    const interaction = ctx.get("userQuestions");
    if (interaction === undefined) {
      throw new Error("当前没有可用的交互式用户确认通道；请让用户直接运行 /focus 命令。");
    }
    try {
      const answer = await interaction.ask({ questions, agent, signal });
      return { dismissed: false, answers: answer.answers };
    } catch (error) {
      if (error?.code === "ASK_CANCELLED") return { dismissed: true, answers: [] };
      throw error;
    }
  }

  function answerItem(answers, id) {
    const items = answers.filter((entry) => entry.id === id);
    return items.length === 1 ? items[0] : undefined;
  }

  function singleChoice(item) {
    if (item === undefined || !Array.isArray(item.selected) || item.selected.length !== 1) return "";
    return stripRecommendation(item.selected[0]);
  }

  async function askUser(agent, signal, question) {
    const asked = await askQuestions(agent, signal, [question]);
    if (asked.dismissed) return { dismissed: true, approved: false, feedback: "" };
    const item = answerItem(asked.answers, question.id);
    const feedback = typeof item?.custom === "string" ? item.custom.trim() : "";
    const approvedLabel = stripRecommendation(question.options[0].label);
    const approved =
      item !== undefined &&
      feedback === "" &&
      singleChoice(item) === approvedLabel;
    return {
      dismissed: false,
      approved,
      feedback,
    };
  }

  function selectedChecklistItems(item, baseItems) {
    const selected = new Set((item?.selected ?? []).map(stripRecommendation));
    const result = baseItems.filter((text) => selected.has(text));
    const seen = new Set(result.map((text) => text.trim().replace(/\s+/gu, " ")));
    for (const text of customItems(item?.custom)) {
      const key = text.trim().replace(/\s+/gu, " ");
      if (!seen.has(key)) {
        result.push(text);
        seen.add(key);
      }
    }
    return result;
  }

  /**
   * Show the preset's suggested constraints, acceptance criteria and
   * out-of-scope items as three multi-select cards. Every item carries the
   * Web card's recommended marker, so all start checked; the user can uncheck
   * individual entries and add custom lines.
   */
  async function askPresetChecklist(agent, signal, presetId, preset, task, baseContract) {
    const fields = [
      {
        key: "constraints",
        id: "focus-template-constraints",
        header: "Focus · 约束",
        question: "勾选要采用的约束（默认全选，可取消勾选）",
        help: "可在自定义输入中补充约束，每行一项。",
      },
      {
        key: "acceptance",
        id: "focus-template-acceptance",
        header: "Focus · 验收",
        question: "勾选要采用的验收标准（至少保留或填写一项）",
        help: "可在自定义输入中补充验收项，每行一项。",
      },
      {
        key: "out_of_scope",
        id: "focus-template-out-of-scope",
        header: "Focus · 不做",
        question: "勾选明确不做的事项（默认全选，可取消勾选）",
        help: "可在自定义输入中补充“不做”的事项，每行一项。",
      },
    ];
    const questions = fields.map((field) => ({
      id: field.id,
      header: field.header,
      question: field.question,
      detail: `模板：${preset.label}\n目标：${baseContract.goal}\n${field.help}`,
      options: baseContract[field.key].map((text) => ({ label: recommendedLabel(text) })),
      multiSelect: true,
    }));
    const asked = await askQuestions(agent, signal, questions);
    if (asked.dismissed) return { dismissed: true };
    const overrides = {};
    for (const field of fields) {
      overrides[field.key] = selectedChecklistItems(
        answerItem(asked.answers, field.id),
        baseContract[field.key],
      );
    }
    if (overrides.acceptance.length === 0) {
      throw new Error("验收项至少需要保留或填写一项；本次未启用 Focus 模式。");
    }
    return {
      dismissed: false,
      contract: buildPresetContract(presetId, task, overrides),
    };
  }

  const focusProposeTool = {
    name: "focus_propose",
    host: "independent",
    description:
      "提交任务契约，弹窗请用户批准后启用 DSH 原生强制专注模式。两种用法：① 提供 preset（docs/code/bugfix/research）+ task，自动带入该类型的推荐目标、约束、验收和“不做”，用户可逐项勾选调整；② 不提供 preset，直接给 goal、constraints、acceptance（可选 out_of_scope）。批准后从 plan 开始，系统提示自动带契约，工具按阶段由 DSH 真正限制和拦截。用户未批准不会启用；已启用时拒绝再次提交。",
    parameters: objectSchema(
      {
        preset: {
          type: "string",
          enum: PRESET_ORDER,
          description: "可选任务模板：docs=写文档，code=写代码，bugfix=修 Bug，research=调研评估。提供 preset 时必须同时提供 task。",
        },
        task: {
          type: "string",
          description: "preset 模式下必填：用一句话说明具体要做的任务，会填入模板目标。不要与 goal 模式混用。",
        },
        goal: { type: "string", minLength: 1, maxLength: 300, description: "不使用 preset 时的具体目标（最多 300 字符）。使用 preset 时不要填 goal，填 task。" },
        constraints: {
          ...stringArray(),
          description: "约束列表。不使用 preset 时必填（可为空数组）；使用 preset 时可选，显式提供就覆盖模板的约束。",
        },
        acceptance: {
          ...stringArray(),
          description: "可验收标准。不使用 preset 时必填且至少一项；使用 preset 时可选，显式提供就覆盖模板。",
        },
        out_of_scope: { ...stringArray(), description: "明确不做的事项。两种模式都可用；preset 模式不提供则用模板建议。" },
      },
    ),
    output: {
      schema: objectSchema(
        {
          started: { type: "boolean" },
          phase: { type: "string" },
          acceptance_ids: stringArray(),
          message: { type: "string" },
        },
        ["started", "phase", "acceptance_ids", "message"],
      ),
      render: renderJson,
    },
    async execute(args, exec) {
      const agent = exec.agent;
      if (agent === undefined) throw new Error("focus_propose 需要调用它的 Agent。");
      const state = getState(agent);
      if (state.active) throw new Error("Focus 模式已启用；请先由用户运行 /focus off 再提交新契约。");
      if (!state.canStart) throw new Error("子代理不能启动 Focus 模式。");

      const usingPreset = args?.preset !== undefined;
      let presetInfo;
      let presetTask = "";
      let contract;
      if (usingPreset) {
        presetInfo = resolvePreset(args.preset);
        if (args.goal !== undefined) {
          throw new Error("使用 preset 时不要同时提供 goal；请把具体任务写在 task 中。");
        }
        presetTask = typeof args.task === "string" ? args.task.trim() : "";
        if (presetTask === "") {
          throw new Error("使用 preset 时必须提供非空的 task（一句话说明具体任务）。只给类型不够，无法生成具体目标。");
        }
        const overrides = {};
        for (const key of ["constraints", "acceptance", "out_of_scope"]) {
          if (args[key] !== undefined) overrides[key] = args[key];
        }
        contract = buildPresetContract(presetInfo.id, presetTask, overrides);
      } else {
        if (args?.task !== undefined) {
          throw new Error("task 只与 preset 搭配使用；不使用模板时请用 goal。");
        }
        if (args?.goal === undefined || args?.constraints === undefined || args?.acceptance === undefined) {
          throw new Error("不使用 preset 时需要 goal、constraints、acceptance；或者提供 preset + task 使用模板。");
        }
        contract = normalizeContract({
          goal: args.goal,
          constraints: args.constraints,
          acceptance: args.acceptance,
          out_of_scope: args.out_of_scope ?? [],
        });
      }
      let ids = acceptanceIds(contract);
      const detailLines = [];
      if (usingPreset) {
        detailLines.push(`模板：${presetInfo.preset.label}（${presetInfo.id}）— ${presetInfo.preset.description}`, "");
      }
      detailLines.push(
        formatContract(contract),
        "",
        "批准后从 plan（只读规划）开始；阶段切换必须由用户运行 /focus step 或批准你的切换请求。",
        "限制由 DSH 的工具过滤与执行 guard 共同实施；写入、shell、委派和后台调度等不在白名单内的工具不可用。",
        "契约与运行状态只保存在当前 DSH 进程内，重启或重新加载插件后需重新启用。",
      );
      const question = usingPreset
        ? {
            id: "focus-start",
            header: `Focus 原生强制模式 · ${presetInfo.preset.label}`,
            question: "批准这个任务契约吗？可以直接采用建议，也可以自己逐项勾选。",
            detail: detailLines.join("\n"),
            options: [
              {
                label: recommendedLabel(USE_PRESET),
                description: "采用当前全部建议项，立即启用 plan 阶段。",
              },
              {
                label: CUSTOMIZE_PRESET,
                description: "打开约束、验收、“不做”的多选清单，可取消勾选或补充自定义项，然后再启用。",
              },
              {
                label: CANCEL_START,
                description: "不启用；不改变当前状态。",
              },
            ],
          }
        : optionQuestion(
            "focus-start",
            "Focus 原生强制模式",
            "批准这个任务契约，并进入只读的 plan 阶段吗？",
            detailLines.join("\n"),
            APPROVE_START,
            CANCEL_START,
            "启用 DSH 原生工具限制，从 plan 开始。",
            "不启用；不改变当前状态。",
          );
      const asked = await askQuestions(agent, exec.signal, [question]);
      if (asked.dismissed) {
        exec.concludeTurn();
        return { started: false, phase: "inactive", acceptance_ids: ids, message: "用户关闭了确认窗口，尚未启用 Focus 模式。" };
      }
      const item = answerItem(asked.answers, question.id);
      const choice = singleChoice(item);
      const feedback = typeof item?.custom === "string" ? item.custom.trim() : "";
      if (usingPreset && choice === CUSTOMIZE_PRESET && feedback === "") {
        const customized = await askPresetChecklist(
          agent,
          exec.signal,
          presetInfo.id,
          presetInfo.preset,
          presetTask,
          contract,
        );
        if (customized.dismissed) {
          exec.concludeTurn();
          return { started: false, phase: "inactive", acceptance_ids: ids, message: "用户关闭了逐项勾选窗口，尚未启用 Focus 模式。" };
        }
        contract = customized.contract;
        ids = acceptanceIds(contract);
      } else if (
        (usingPreset && (choice !== USE_PRESET || feedback !== "")) ||
        (!usingPreset && (choice !== APPROVE_START || feedback !== ""))
      ) {
        throw new Error(
          feedback === ""
            ? "用户取消或未批准该任务契约，Focus 模式尚未启用。请根据用户意见修改后重新提交。"
            : `用户未批准该契约，反馈：${feedback}`,
        );
      }
      activate(agent, state, contract);
      return {
        started: true,
        phase: "plan",
        acceptance_ids: ids,
        message: usingPreset
          ? `已按「${presetInfo.preset.label}」模板启用 Focus 原生强制模式，当前为 plan；任务契约自动注入，工具按阶段受限。`
          : "Focus 原生强制模式已启用，当前为 plan。任务契约已自动注入后续请求，工具已按阶段限制。",
      };
    },
  };

  const focusCheckTool = {
    name: "focus_check",
    host: "independent",
    description:
      "记录各验收项的证据清单（自检，不是独立核验）。evidence 可传 {A1:'证据'} 对象或 {id,proof} 数组；未提供的项保留原值，新证据覆盖同项旧值。返回是否齐全及缺失编号。只有 execute/verify 阶段可用；进入 answer 前必须全部齐全。",
    parameters: objectSchema({
      evidence: {
        description: "验收证据：{\"A1\":\"测试日志：…\", \"A2\":\"文件位置…\"}，或 [{id,proof}]。",
      },
    }, ["evidence"]),
    output: {
      schema: objectSchema(
        {
          pass: { type: "boolean" },
          checked: { type: "integer" },
          total: { type: "integer" },
          missing: stringArray(),
          phase: { type: "string" },
        },
        ["pass", "checked", "total", "missing", "phase"],
      ),
      render: renderJson,
    },
    async execute(args, exec) {
      const state = requireActive(exec.agent);
      if (state.phase !== "execute" && state.phase !== "verify") {
        throw new Error(`focus_check 只在 execute/verify 阶段可用；当前是 ${state.phase}。`);
      }
      if (args === null || typeof args !== "object" || !Object.hasOwn(args, "evidence")) {
        throw new Error("focus_check 需要 evidence 参数。");
      }
      const merged = mergeEvidence(state.contract, state.evidence, args.evidence);
      state.evidence = merged;
      const status = evidenceStatus(state.contract, state.evidence);
      return { ...status, phase: state.phase };
    },
  };

  const focusRequestStepTool = {
    name: "focus_request_step",
    host: "independent",
    description:
      "请求用户批准切换 Focus 阶段。调用会弹出确认；只有用户批准后才真正切换并重算工具白名单。当前阶段完成或需要其他工具时使用；不要假定已切换。用户拒绝则报错并保持当前阶段。",
    parameters: objectSchema(
      {
        phase: {
          type: "string",
          enum: PHASE_ORDER,
          description: "目标阶段：plan / execute / verify / answer。",
        },
        reason: { type: "string", minLength: 1, description: "向用户说明为什么需要切换（简短具体）。" },
      },
      ["phase", "reason"],
    ),
    output: {
      schema: objectSchema(
        {
          changed: { type: "boolean" },
          phase: { type: "string" },
          message: { type: "string" },
        },
        ["changed", "phase", "message"],
      ),
      render: renderJson,
    },
    async execute(args, exec) {
      const agent = exec.agent;
      const state = requireActive(agent);
      const target = resolvePhase(args?.phase);
      const reason = typeof args?.reason === "string" ? args.reason.trim() : "";
      if (reason === "") throw new Error("focus_request_step 需要非空的 reason。");
      if (args.phase === state.phase) {
        return { changed: false, phase: state.phase, message: `已经处于 ${state.phase} 阶段。` };
      }
      if (args.phase === "answer") {
        const status = evidenceStatus(state.contract, state.evidence);
        if (!status.pass) {
          throw new Error(
            `还不能请求进入 answer：缺少 ${status.missing.join(", ")} 的证据。请先在可提交证据的阶段用 focus_check 补齐。`,
          );
        }
      }
      const current = PHASES[state.phase];
      const detail = [
        `当前阶段：${state.phase}（${current.label}）— ${current.summary}`,
        `目标阶段：${args.phase}（${target.label}）— ${target.summary}`,
        `模型给出的原因：${reason}`,
        "",
        "批准后切换立即生效：下一模型步骤使用新工具白名单，新 guard 立即拒绝不属于新阶段的调用。",
        "回到 plan/execute 会清空已收集的验收证据；进入 answer 需要全部 A# 证据齐全。",
      ].join("\n");
      const decision = await askUser(
        agent,
        exec.signal,
        optionQuestion(
          "focus-step",
          "Focus 阶段切换",
          `批准从 ${state.phase} 切换到 ${args.phase} 吗？`,
          detail,
          APPROVE_STEP,
          KEEP_STEP,
          `立即进入 ${args.phase} 并应用该阶段工具限制。`,
          `继续留在 ${state.phase}，工具限制不变。`,
        ),
      );
      if (decision.dismissed) {
        exec.concludeTurn();
        return { changed: false, phase: state.phase, message: `用户关闭了确认窗口，仍处于 ${state.phase}。` };
      }
      if (!decision.approved) {
        throw new Error(
          decision.feedback === ""
            ? `用户未批准切换，仍处于 ${state.phase} 阶段。`
            : `用户未批准切换，仍处于 ${state.phase}。反馈：${decision.feedback}`,
        );
      }
      try {
        transitionPhase(agent, state, args.phase);
      } catch (error) {
        throw new Error(errorText(error));
      }
      return {
        changed: true,
        phase: state.phase,
        message: `用户已批准，Focus 阶段切换为 ${state.phase}；工具限制已重新应用。`,
      };
    },
  };

  const focusValidateOutputTool = {
    name: "focus_validate_output",
    host: "independent",
    description:
      "校验严格最终答案 JSON 文本：只能有 answer（1..1200 字符）、citations（字符串数组，最多 20 条、每条最多 500 字符）、confidence（0..1）；拒绝额外字段、Markdown 围栏和 NaN。只检查结构与长度，不核验引用真实或改写内容。只在 verify/answer 阶段可用。",
    parameters: objectSchema(
      {
        output: {
          type: "string",
          description: "原始 JSON 文本，不要 Markdown 代码围栏。",
        },
      },
      ["output"],
    ),
    output: {
      schema: objectSchema({
        valid: { type: "boolean" },
        errors: stringArray(),
      }, ["valid"]),
      render: renderJson,
    },
    async execute(args) {
      return validateOutput(args?.output);
    },
  };

  const TOOL_DEFINITIONS = {
    focus_propose: focusProposeTool,
    focus_check: focusCheckTool,
    focus_request_step: focusRequestStepTool,
    focus_validate_output: focusValidateOutputTool,
  };

  ctx.systemPrompt.section({
    name: "focus:contract",
    order: ctx.systemPrompt.getSectionOrder("PLAN_POLICY") + 10,
    interpolate: false,
    retirement: "Focus 原生强制模式已卸载；此前的任务契约与阶段工具限制不再适用。",
    text: (context) => {
      const agent = context?.agent;
      if (agent === undefined) return "";
      const state = states.get(agent);
      if (state === undefined || !state.active) return "";
      return formatPrompt(state);
    },
  });

  ctx.on("agent/created", ({ agent }) => {
    initAgent(agent);
  });

  ctx.on("agent/disposed", ({ agent }) => {
    const state = states.get(agent);
    if (state !== undefined) {
      clearRules(state);
      disposeAgentTools(state);
      states.delete(agent);
    }
  });

  ctx.effect(() => () => {
    for (const state of states.values()) {
      clearRules(state);
      disposeAgentTools(state);
    }
    states.clear();
  }, "focus-native: dispose per-agent tools, restrictions and guards");

  for (const agent of ctx.agents.list()) initAgent(agent);

  function statusText(agent) {
    const state = states.get(agent);
    if (state === undefined || !state.active) {
      return [
        "Focus 原生强制模式：未启用。",
        "选模板并勾选：/focus new；用模板推荐项直接开始：/focus docs|code|bugfix|research <任务说明>。",
        "也可以让模型调用 focus_propose 并批准，或由用户运行 /focus start <契约 JSON>。",
        "查看帮助：/focus help",
      ].join("\n");
    }
    const definition = PHASES[state.phase];
    const evidence = evidenceStatus(state.contract, state.evidence);
    return [
      "Focus 原生强制模式：已启用（工具限制由 DSH 执行）",
      `阶段：${state.phase}（${definition.label}）— ${definition.summary}`,
      formatContract(state.contract),
      `本阶段允许的工作工具：${state.visibleWork.join(", ") || "（无）"}`,
      `本阶段 Focus 工具：${[...state.focusTools].join(", ") || "（无）"}`,
      `证据：${evidence.checked}/${evidence.total}${evidence.missing.length > 0 ? `；缺 ${evidence.missing.join(", ")}` : "；已齐全（自检）"}`,
      "切换：/focus step <plan|execute|verify|answer>　停止：/focus off　刷新工具目录：/focus refresh",
    ].join("\n");
  }

  const helpText = [
    "用法：",
    "/focus status：查看契约、阶段、实际可用工具与证据。",
    "/focus new [任务说明]：打开模板选择；自动列出推荐约束/验收/不做，逐项勾选或取消勾选，也可补充自定义项。",
    "/focus docs <任务说明>：用“写文档”模板的全部推荐项直接启用。",
    "/focus code <任务说明>：用“写代码”模板的全部推荐项直接启用。",
    "/focus bugfix <任务说明>：用“修 Bug”模板的全部推荐项直接启用。",
    "/focus research <任务说明>：用“调研评估”模板的全部推荐项直接启用。",
    "写文档模板别名：/focus doc；修 Bug 别名：/focus bug。直接启用的模板可用 /focus off 后重新 /focus new 勾选。",
    "/focus step <plan|execute|verify|answer>：用户直接切换阶段（进入 answer 需 A# 证据齐全）。",
    "/focus off：停止并解除全部工具限制，清空当前任务状态。",
    "/focus refresh：重新读取工具目录并应用当前阶段限制。",
    "/focus start <JSON>：由用户直接启用，JSON 需含 goal、constraints、acceptance，可选 out_of_scope。",
    "模型可调用 focus_propose 起草契约，但必须经你在弹窗中批准；模型不能自行切换阶段或解除限制。",
  ].join("\n");

  ctx.inject(["commands"], (commandCtx) => {
    commandCtx.commands.register({
      name: "focus",
      description: "启用/切换 DSH 原生强制专注模式（契约 + 工具白名单）",
      input: {
        hint: "[status|new [任务]|docs/code/bugfix/research <任务>|step <phase>|off|refresh|help|start <JSON>]",
      },
      handler: async ({ agent, rawInput, signal }) => {
        const raw = rawInput.trim();
        const state = states.get(agent) ?? (initAgent(agent), states.get(agent));
        if (raw === "" || raw === "status") return { kind: "success", text: statusText(agent) };
        if (raw === "help") return { kind: "success", text: helpText };
        if (raw === "off") {
          const changed = state !== undefined && deactivate(agent, state);
          return { kind: "success", text: changed ? "Focus 原生强制模式已关闭，工具限制已解除，任务状态已清空。" : "Focus 原生强制模式已经处于关闭状态。" };
        }
        if (raw === "refresh") {
          if (state === undefined || !state.active) return { kind: "error", text: "Focus 模式未启用，无需刷新。" };
          try {
            syncAgent(agent, state);
            return { kind: "success", text: statusText(agent) };
          } catch (error) {
            return { kind: "error", text: `刷新失败，当前限制可能未更新：${errorText(error)}` };
          }
        }
        const firstSpace = raw.search(/\s/u);
        const head = firstSpace === -1 ? raw : raw.slice(0, firstSpace);
        const rest = firstSpace === -1 ? "" : raw.slice(firstSpace).trim();
        if (head === "new") {
          if (state === undefined) return { kind: "error", text: "无法初始化该 Agent 的 Focus 状态。" };
          if (state.active) return { kind: "error", text: "Focus 模式已启用；先 /focus off 才能开始新任务。" };
          let task = rest.trim();
          try {
            const typeOptions = PRESET_ORDER.map((id, index) => ({
              label: index === 0 ? recommendedLabel(FOCUS_PRESETS[id].label) : FOCUS_PRESETS[id].label,
              description: FOCUS_PRESETS[id].description,
            }));
            const initialQuestions = [
              {
                id: "focus-template-type",
                header: "Focus 模板",
                question: "选择任务类型（推荐项默认选中）",
                options: typeOptions,
              },
            ];
            if (task === "") {
              initialQuestions.push({
                id: "focus-template-task",
                header: "Focus 模板",
                question: "用一句话说明具体任务",
                detail: "例如：给 README 补充安装步骤。也可以在 /focus new 后面直接写明任务，避免填写这一页。",
              });
            }
            const asked = await askQuestions(agent, signal, initialQuestions);
            if (asked.dismissed) {
              return { kind: "success", text: "已取消模板选择，未启用 Focus 模式。" };
            }
            const typeLabel = singleChoice(answerItem(asked.answers, "focus-template-type"));
            const presetId = PRESET_ORDER.find((id) => FOCUS_PRESETS[id].label === typeLabel);
            if (presetId === undefined) {
              return { kind: "error", text: "没有选择有效的任务模板，未启用 Focus 模式。" };
            }
            if (task === "") {
              const taskItem = answerItem(asked.answers, "focus-template-task");
              task = typeof taskItem?.custom === "string" ? taskItem.custom.trim() : "";
            }
            if (task === "") {
              return { kind: "error", text: "没有填写具体任务说明，未启用 Focus 模式。可重新运行 /focus new <任务说明>。" };
            }
            const base = buildPresetContract(presetId, task);
            const customized = await askPresetChecklist(
              agent,
              signal,
              presetId,
              FOCUS_PRESETS[presetId],
              task,
              base,
            );
            if (customized.dismissed) {
              return { kind: "success", text: "已取消逐项勾选，未启用 Focus 模式。" };
            }
            if (state.active) return { kind: "error", text: "Focus 模式已经启用，未覆盖当前状态。" };
            activate(agent, state, customized.contract);
            return {
              kind: "success",
              text: `已按「${FOCUS_PRESETS[presetId].label}」模板启用 Focus 原生强制模式，当前为 plan。\n${statusText(agent)}`,
            };
          } catch (error) {
            return { kind: "error", text: errorText(error) };
          }
        }
        const directPresetId = PRESET_ALIASES[head.toLowerCase()];
        if (directPresetId !== undefined) {
          if (state === undefined) return { kind: "error", text: "无法初始化该 Agent 的 Focus 状态。" };
          if (state.active) return { kind: "error", text: "Focus 模式已启用；先 /focus off 才能开始新任务。" };
          if (rest === "") {
            return {
              kind: "error",
              text: `用法：/focus ${head} <任务说明>。想逐项勾选模板建议，请用 /focus new <任务说明>。`,
            };
          }
          try {
            const contract = buildPresetContract(directPresetId, rest);
            activate(agent, state, contract);
            return {
              kind: "success",
              text: `已按「${FOCUS_PRESETS[directPresetId].label}」模板的全部推荐项启用 Focus 原生强制模式，当前为 plan。\n${statusText(agent)}`,
            };
          } catch (error) {
            return { kind: "error", text: errorText(error) };
          }
        }
        if (head === "step" || Object.hasOwn(PHASES, head)) {
          const target = head === "step" ? rest : head;
          if (state === undefined || !state.active) return { kind: "error", text: "Focus 模式尚未启用。先运行 /focus start <JSON> 或让模型调用 focus_propose。" };
          try {
            if (!Object.hasOwn(PHASES, target)) {
              return { kind: "error", text: `未知阶段 "${target}"。可选：${PHASE_ORDER.join("、")}。` };
            }
            const changed = transitionPhase(agent, state, target);
            return { kind: "success", text: changed ? statusText(agent) : `已经处于 ${target} 阶段。\n${statusText(agent)}` };
          } catch (error) {
            return { kind: "error", text: errorText(error) };
          }
        }
        if (head === "start") {
          if (state === undefined) return { kind: "error", text: "无法初始化该 Agent 的 Focus 状态。" };
          if (state.active) return { kind: "error", text: "Focus 模式已启用；先 /focus off 才能开始新契约。" };
          let input;
          try {
            input = JSON.parse(rest);
          } catch (error) {
            return { kind: "error", text: `start 需要有效的契约 JSON：${errorText(error)}` };
          }
          try {
            activate(agent, state, input);
            return { kind: "success", text: `Focus 原生强制模式已启用，当前为 plan。\n${statusText(agent)}` };
          } catch (error) {
            return { kind: "error", text: errorText(error) };
          }
        }
        return { kind: "error", text: `未知的 /focus 参数：${raw}\n${helpText}` };
      },
    });
  });
}
