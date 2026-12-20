/** Dependency-free strict validator for the final structured answer. */

export const OUTPUT_SCHEMA = {
  type: "object",
  required: ["answer", "citations", "confidence"],
  properties: {
    answer: { type: "string", minLength: 1, maxLength: 1200 },
    citations: {
      type: "array",
      maxItems: 20,
      items: { type: "string", minLength: 1, maxLength: 500 },
    },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
  additionalProperties: false,
};

function typeName(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(value, expected) {
  switch (expected) {
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return false;
  }
}

function safeKey(key) {
  const text = String(key);
  return JSON.stringify(text.length > 40 ? `${text.slice(0, 37)}...` : text);
}

/** Validate the JSON Schema keyword subset used by OUTPUT_SCHEMA and tool inputs. */
export function validateSchema(instance, schema, maxErrors = 8) {
  const errors = [];
  const add = (path, message) => {
    if (errors.length < maxErrors) errors.push(`${path}: ${message}`);
  };
  const visit = (value, rule, path) => {
    if (errors.length >= maxErrors || rule === null || typeof rule !== "object") return;
    const expected = rule.type;
    if (expected !== undefined) {
      if (!matchesType(value, expected)) {
        add(path, `expected ${expected}, got ${typeName(value)}`);
        return;
      }
    }
    if (Array.isArray(rule.enum) && !rule.enum.includes(value)) {
      add(path, `must be one of ${JSON.stringify(rule.enum)}`);
    }
    if (typeof value === "string") {
      if (rule.minLength !== undefined && value.length < rule.minLength) {
        add(path, `length must be at least ${rule.minLength}`);
      }
      if (rule.maxLength !== undefined && value.length > rule.maxLength) {
        add(path, `length must be at most ${rule.maxLength}`);
      }
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      if (rule.minimum !== undefined && value < rule.minimum) {
        add(path, `must be >= ${rule.minimum}`);
      }
      if (rule.maximum !== undefined && value > rule.maximum) {
        add(path, `must be <= ${rule.maximum}`);
      }
    }
    if (Array.isArray(value)) {
      if (rule.minItems !== undefined && value.length < rule.minItems) {
        add(path, `needs at least ${rule.minItems} item(s)`);
      }
      if (rule.maxItems !== undefined && value.length > rule.maxItems) {
        add(path, `accepts at most ${rule.maxItems} item(s)`);
      }
      if (rule.items !== undefined) {
        value.forEach((item, index) => visit(item, rule.items, `${path}[${index}]`));
      }
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      const properties = rule.properties ?? {};
      for (const key of rule.required ?? []) {
        if (!Object.hasOwn(value, key)) add(path, `missing required property ${safeKey(key)}`);
      }
      for (const [key, item] of Object.entries(value)) {
        const childPath = `${path}.${key}`;
        if (Object.hasOwn(properties, key)) {
          visit(item, properties[key], childPath);
        } else if (rule.additionalProperties === false) {
          add(path, `unexpected property ${safeKey(key)}`);
        } else if (rule.additionalProperties !== undefined && typeof rule.additionalProperties === "object") {
          visit(item, rule.additionalProperties, childPath);
        }
      }
    }
  };
  visit(instance, schema, "$");
  return errors;
}

/**
 * Parse raw JSON text (no Markdown fences) and validate the final-answer shape.
 * Native JSON.parse cannot detect duplicate object keys; this limitation is
 * documented rather than hidden.
 */
export function validateOutput(output) {
  if (typeof output !== "string") {
    return { valid: false, errors: ["$: output must be a string of raw JSON"] };
  }
  let data;
  try {
    data = JSON.parse(output);
  } catch (error) {
    return { valid: false, errors: [`invalid JSON: ${String(error?.message ?? error).slice(0, 160)}`] };
  }
  const errors = validateSchema(data, OUTPUT_SCHEMA);
  if (errors.length === 0 && data !== null && typeof data === "object" && !Array.isArray(data)) {
    if (typeof data.answer === "string" && data.answer.trim() === "") {
      errors.push("$.answer: must not be blank");
    }
    if (Array.isArray(data.citations)) {
      data.citations.forEach((citation, index) => {
        if (errors.length < 8 && typeof citation === "string" && citation.trim() === "") {
          errors.push(`$.citations[${index}]: must not be blank`);
        }
      });
    }
  }
  return errors.length > 0 ? { valid: false, errors } : { valid: true };
}
