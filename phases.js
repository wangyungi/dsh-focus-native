/**
 * Editable phase policy for the native DSH focus guard.
 *
 * `allow` contains tool-name patterns. A plain name matches exactly; `*`
 * matches any run of characters. Only tools visible in the Agent's inherited
 * catalog are exposed, and a synchronous execution guard checks the same
 * patterns again for every call (including tools registered directly on the
 * Agent and therefore exempt from tools.restrict).
 *
 * Keep this list conservative: execute is intentionally the only phase with
 * write/shell/desktop tools. Verify can inspect files and prior background-job
 * output, but cannot run a shell. Move back to execute (with user approval) if
 * tests must be rerun or fixes are needed.
 */

export const PHASE_ORDER = ["plan", "execute", "verify", "answer"];

export const FOCUS_TOOL_NAMES = Object.freeze([
  "focus_propose",
  "focus_check",
  "focus_request_step",
  "focus_validate_output",
]);

const READ_ONLY_WEB = [
  "web_search",
  "web_fetch",
  "mcp__anysearch__batch_search",
  "mcp__anysearch__extract",
  "mcp__anysearch__get_sub_domains",
  "mcp__anysearch__search",
];

const READ_ONLY_MCP_RESOURCES = [
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
];

export const PHASES = {
  plan: {
    label: "规划",
    summary: "只读调研、查资料、形成方案；不能写文件、运行命令或委派子代理。",
    allow: [
      "read",
      "read_image",
      "glob",
      "grep",
      "skill",
      "cordis_inspect",
      "load_workspace_dependencies",
      ...READ_ONLY_WEB,
      ...READ_ONLY_MCP_RESOURCES,
      "timeline_tree",
      "timeline_tasks",
      "timeline_read",
      "timeline_pull",
      "timeline_reply",
      "get_goal",
      "create_goal",
      "update_goal",
      "ask_user_question",
    ],
    focusTools: ["focus_request_step"],
  },
  execute: {
    label: "执行",
    summary: "按契约修改、运行命令和生成交付物；这是唯一允许写入与运行命令的阶段。",
    allow: [
      "read",
      "read_image",
      "glob",
      "grep",
      "write",
      "edit",
      "apply_patch",
      "pwsh",
      "cua_run_code",
      "job_output",
      "job_list",
      "job_kill",
      "terminal_open",
      "terminal_send",
      "terminal_read",
      "terminal_signal",
      "terminal_close",
      "terminal_list",
      "user_terminal_list",
      "user_terminal_read",
      "web_search",
      "web_fetch",
      "skill",
      "cordis_inspect",
      "load_workspace_dependencies",
      ...READ_ONLY_WEB,
      ...READ_ONLY_MCP_RESOURCES,
      "timeline_tree",
      "timeline_tasks",
      "timeline_read",
      "timeline_pull",
      "timeline_reply",
      "get_goal",
      "create_goal",
      "update_goal",
      "present",
      "ask_user_question",
    ],
    focusTools: ["focus_check", "focus_request_step"],
  },
  verify: {
    label: "验证",
    summary: "只读核对实现与已有测试/任务输出，提交逐项证据；不能改文件或运行 shell。需要重跑测试时申请回到 execute。",
    allow: [
      "read",
      "read_image",
      "glob",
      "grep",
      "cordis_inspect",
      "job_output",
      "job_list",
      ...READ_ONLY_WEB,
      ...READ_ONLY_MCP_RESOURCES,
      "timeline_read",
      "timeline_pull",
      "get_goal",
      "ask_user_question",
    ],
    focusTools: ["focus_check", "focus_validate_output", "focus_request_step"],
  },
  answer: {
    label: "交付",
    summary: "只提交最终答复；普通工作工具全部隐藏并拒绝。需要返工或补证据时先请求回到 execute/verify。",
    allow: [],
    focusTools: ["focus_validate_output", "focus_request_step"],
  },
};

const regexCache = new Map();

function globRegex(pattern) {
  let compiled = regexCache.get(pattern);
  if (compiled !== undefined) return compiled;
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  compiled = new RegExp(`^${escaped}$`);
  regexCache.set(pattern, compiled);
  return compiled;
}

/** Exact names and simple `*` patterns; no other glob syntax is interpreted. */
export function matchesTool(name, patterns) {
  for (const pattern of patterns) {
    if (pattern === name || globRegex(pattern).test(name)) return true;
  }
  return false;
}

export function resolvePhase(phase) {
  if (typeof phase !== "string" || !Object.hasOwn(PHASES, phase)) {
    throw new Error(`未知阶段 "${String(phase)}"。可选：${PHASE_ORDER.join("、")}。`);
  }
  return PHASES[phase];
}

export function focusToolsForPhase(phase) {
  return [...resolvePhase(phase).focusTools];
}

export function allowedPatternsForPhase(phase) {
  return [...resolvePhase(phase).allow];
}
