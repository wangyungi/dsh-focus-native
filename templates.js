/**
 * Editable task templates for focus mode.
 *
 * Each list is shown as checkboxes in the DSH question card. Every default
 * item is marked "（推荐）" so the Web card preselects it; the user can
 * uncheck suggestions that do not fit and add custom items in the text field.
 */

import { normalizeContract } from "./contract.js";

export const PRESET_ORDER = ["docs", "code", "bugfix", "research"];

export const PRESET_ALIASES = {
  doc: "docs",
  docs: "docs",
  document: "docs",
  code: "code",
  feature: "code",
  bug: "bugfix",
  fix: "bugfix",
  bugfix: "bugfix",
  research: "research",
  investigate: "research",
};

export const FOCUS_PRESETS = {
  docs: {
    label: "写文档",
    description: "说明文档、教程、README 或方案文档；重视准确性、结构和可读性。",
    goalTemplate: "完成「{task}」的文档写作并自检，交付事实准确、可直接使用的成稿。",
    constraints: [
      "只改与任务相关的文档，不重构无关内容",
      "以现有代码、文件或资料为准，不编造事实",
      "沿用项目原有术语、结构和写作风格",
    ],
    acceptance: [
      "覆盖任务要求的全部主题，结构清晰",
      "关键事实、命令、路径和示例均已核对",
      "成稿保存在约定位置，格式可正常打开或渲染",
    ],
    outOfScope: [
      "不修改与文档无关的代码、配置或依赖",
      "不擅自发布、推送或部署",
    ],
  },
  code: {
    label: "写代码",
    description: "实现功能或修改代码；重视最小改动、可运行结果和回归测试。",
    goalTemplate: "完成「{task}」的代码实现与验证，交付可运行、可复核的改动。",
    constraints: [
      "只做任务必需的最小改动，不重构无关模块",
      "不新增第三方依赖，除非用户明确同意",
      "保持现有接口和兼容行为，不扩大范围",
      "不改用户配置，不做无关的安装或部署",
    ],
    acceptance: [
      "任务要求的功能或接口已实现并可运行",
      "相关测试通过，记录实际命令与结果",
      "关键行为有回归验证，改动范围清楚",
    ],
    outOfScope: [
      "不做未被要求的大规模重构或格式化",
      "不推送、发布、部署或改写无关文件",
    ],
  },
  bugfix: {
    label: "修 Bug",
    description: "复现并修复缺陷；重视根因、最小修复和回归验证。",
    goalTemplate: "定位并修复「{task}」，交付根因说明、最小修复和回归验证。",
    constraints: [
      "先复现再修复，不靠猜测改动",
      "只改与缺陷根因相关的代码",
      "不新增依赖，保持现有接口兼容",
    ],
    acceptance: [
      "说明缺陷根因、触发条件和影响范围",
      "修复前失败、修复后通过的验证证据齐全",
      "相关回归测试通过，无明显副作用",
    ],
    outOfScope: [
      "不顺手重构或大规模格式化无关代码",
      "不改生产环境、不部署、不推送",
    ],
  },
  research: {
    label: "调研评估",
    description: "资料调研、技术选型或方案比较；重视来源、依据、建议和不确定性。",
    goalTemplate: "围绕「{task}」完成有依据的调研，交付清晰结论和建议。",
    constraints: [
      "区分事实、推断和假设，标注来源与时间",
      "优先采用可追溯的一手资料或实际数据",
      "不修改项目文件或安装依赖",
    ],
    acceptance: [
      "明确问题范围、比较维度和筛选标准",
      "关键结论有引用或可复核证据",
      "给出建议、适用条件和不确定性",
    ],
    outOfScope: [
      "不直接实施方案、采购或部署",
      "不把未验证的推测写成事实",
    ],
  },
};

const RECOMMENDED_SUFFIX = "（推荐）";
const RECOMMENDED_PATTERN = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/iu;

export function resolvePreset(input) {
  const raw = typeof input === "string" ? input.trim().toLowerCase() : "";
  const id = PRESET_ALIASES[raw];
  if (id === undefined) {
    throw new Error(`未知模板 "${String(input)}"。可选：${PRESET_ORDER.map((key) => `${key}（${FOCUS_PRESETS[key].label}）`).join("、")}。`);
  }
  return { id, preset: FOCUS_PRESETS[id] };
}

export function recommendedLabel(text) {
  return `${text}${RECOMMENDED_SUFFIX}`;
}

/** Mirror the Web card's parsing so answers work with or without the marker. */
export function stripRecommendation(label) {
  return String(label).replace(RECOMMENDED_PATTERN, "");
}

export function buildPresetGoal(presetId, task) {
  const { preset } = resolvePreset(presetId);
  if (typeof task !== "string" || task.trim() === "") {
    throw new Error("使用模板时需要具体的任务说明（例如：给 README 补充安装步骤）。");
  }
  return preset.goalTemplate.replaceAll("{task}", task.trim());
}

/**
 * Build a normalized contract from a preset. Explicit override arrays are
 * used verbatim when supplied (so the user's unchecked checkboxes win).
 */
export function buildPresetContract(presetId, task, overrides = {}) {
  const { preset } = resolvePreset(presetId);
  return normalizeContract({
    goal: buildPresetGoal(presetId, task),
    constraints: overrides.constraints ?? preset.constraints,
    acceptance: overrides.acceptance ?? preset.acceptance,
    out_of_scope: overrides.out_of_scope ?? preset.outOfScope,
  });
}

export function customItems(custom) {
  if (typeof custom !== "string") return [];
  return custom
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}
