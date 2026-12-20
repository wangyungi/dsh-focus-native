/** Pure contract and evidence rules shared by the native plugin and its tests. */

export const LIMITS = Object.freeze({
  goal: 300,
  item: 240,
  items: 12,
  evidence: 1000,
});

function plainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value, field, limit) {
  if (typeof value !== "string") throw new Error(`${field} 必须是字符串。`);
  const text = value.trim().replace(/\s+/gu, " ");
  if (text === "") throw new Error(`${field} 不能为空。`);
  if (text.length > limit) throw new Error(`${field} 超过 ${limit} 个字符。`);
  return text;
}

function cleanItems(value, field, { allowEmpty }) {
  if (!Array.isArray(value)) throw new Error(`${field} 必须是字符串数组。`);
  if (!allowEmpty && value.length === 0) throw new Error(`${field} 至少需要一项。`);
  if (value.length > LIMITS.items) throw new Error(`${field} 最多 ${LIMITS.items} 项。`);
  const result = [];
  for (let index = 0; index < value.length; index += 1) {
    const text = cleanText(value[index], `${field}[${index}]`, LIMITS.item);
    if (result.includes(text)) throw new Error(`${field} 不能有重复项：${text}`);
    result.push(text);
  }
  return result;
}

/**
 * Validate and normalize a proposed contract. Unknown fields are rejected so a
 * typo cannot silently leave a constraint unset.
 */
export function normalizeContract(input) {
  if (!plainObject(input)) throw new Error("任务契约必须是一个对象。");
  const allowed = new Set(["goal", "constraints", "acceptance", "out_of_scope"]);
  const unknown = Object.keys(input).filter((key) => !allowed.has(key));
  if (unknown.length > 0) throw new Error(`任务契约包含未知字段：${unknown.join(", ")}`);
  return {
    goal: cleanText(input.goal, "goal", LIMITS.goal),
    constraints: cleanItems(input.constraints, "constraints", { allowEmpty: true }),
    acceptance: cleanItems(input.acceptance, "acceptance", { allowEmpty: false }),
    out_of_scope:
      input.out_of_scope === undefined
        ? []
        : cleanItems(input.out_of_scope, "out_of_scope", { allowEmpty: true }),
  };
}

export function acceptanceIds(contract) {
  return contract.acceptance.map((_, index) => `A${index + 1}`);
}

/** Compact model-facing contract; IDs are stable for evidence collection. */
export function formatContract(contract) {
  const lines = [`目标: ${contract.goal}`];
  if (contract.constraints.length > 0) {
    lines.push(
      `约束: ${contract.constraints.map((text, index) => `[C${index + 1}] ${text}`).join("; ")}`,
    );
  }
  lines.push(
    `验收: ${contract.acceptance.map((text, index) => `[A${index + 1}] ${text}`).join("; ")}`,
  );
  if (contract.out_of_scope.length > 0) {
    lines.push(
      `不做: ${contract.out_of_scope.map((text, index) => `[O${index + 1}] ${text}`).join("; ")}`,
    );
  }
  return lines.join("\n");
}

function normalizeEvidenceEntry(id, proof, validIds) {
  if (typeof id !== "string" || !validIds.has(id)) {
    throw new Error(`未知验收编号 "${String(id)}"；应为 ${[...validIds].join(", ")} 之一。`);
  }
  if (typeof proof !== "string") throw new Error(`evidence[${id}] 必须是字符串。`);
  const text = proof.trim();
  if (text === "") throw new Error(`evidence[${id}] 不能为空。`);
  if (text.length > LIMITS.evidence) {
    throw new Error(`evidence[${id}] 超过 ${LIMITS.evidence} 个字符。`);
  }
  return [id, text];
}

/**
 * Merge new evidence into the existing map. Accept either an object
 * `{A1: "proof"}` or an array `[{id:"A1", proof:"..."}]`.
 */
export function mergeEvidence(contract, existing, input) {
  const validIds = new Set(acceptanceIds(contract));
  const updates = new Map();
  if (Array.isArray(input)) {
    for (let index = 0; index < input.length; index += 1) {
      const entry = input[index];
      if (!plainObject(entry)) throw new Error(`evidence[${index}] 必须是 {id, proof} 对象。`);
      const extra = Object.keys(entry).filter((key) => key !== "id" && key !== "proof");
      if (extra.length > 0) throw new Error(`evidence[${index}] 含未知字段：${extra.join(", ")}`);
      const [id, proof] = normalizeEvidenceEntry(entry.id, entry.proof, validIds);
      updates.set(id, proof);
    }
  } else if (plainObject(input)) {
    for (const [id, proof] of Object.entries(input)) {
      const [normalizedId, text] = normalizeEvidenceEntry(id, proof, validIds);
      updates.set(normalizedId, text);
    }
  } else {
    throw new Error("evidence 必须是 A# 到证据文本的对象，或 {id, proof} 数组。");
  }
  const merged = { ...existing };
  for (const [id, proof] of updates) merged[id] = proof;
  return merged;
}

export function evidenceStatus(contract, evidence) {
  const ids = acceptanceIds(contract);
  const missing = ids.filter((id) => typeof evidence[id] !== "string" || evidence[id].trim() === "");
  return {
    pass: missing.length === 0,
    checked: ids.length - missing.length,
    total: ids.length,
    missing,
  };
}
