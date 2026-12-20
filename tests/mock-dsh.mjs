/** Small in-process DSH stand-in for exercising restrictions, guards and approvals. */

const DEFAULT_BASE_TOOLS = [
  "read",
  "read_image",
  "glob",
  "grep",
  "write",
  "edit",
  "apply_patch",
  "pwsh",
  "write_file",
  "web_search",
  "web_fetch",
  "skill",
  "cordis_inspect",
  "load_workspace_dependencies",
  "timeline_read",
  "timeline_pull",
  "timeline_tree",
  "timeline_tasks",
  "timeline_reply",
  "ask_user_question",
  "present",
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
  "cua_run_code",
  "plugin_manager",
  "dsh_mcp_pro",
  "dsh_market_pro",
  "schedule_create",
  "subagent",
  "subagent_fork",
  "workflow",
  "send_message",
  "list_agents",
  "wait_agent",
  "mcp__anysearch__search",
  "mcp__anysearch__extract",
  "mcp__anysearch__get_sub_domains",
  "mcp__anysearch__batch_search",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
  "get_goal",
  "create_goal",
  "update_goal",
];

export function createHarness({ withUserQuestions = true } = {}) {
  const baseTools = DEFAULT_BASE_TOOLS.map((name) => ({ name, builtinStub: true }));
  const agents = new Map();
  const sections = [];
  const listeners = new Map();
  const commands = new Map();
  const pluginDisposers = [];
  const restrictions = new Map();
  const guards = new Map();
  const ownTools = new Map();
  const questions = [];
  const askAnswers = [];
  const logs = [];
  const executed = [];
  let concludedTurns = 0;
  let userQuestionsAvailable = withUserQuestions;

  const scopedTools = (agent) => ({
    getAll() {
      return toolsService.getAll(agent);
    },
    get(name) {
      return toolsService.get(name, agent);
    },
    restrict(filter) {
      return toolsService.restrict(agent, filter);
    },
    guard(guard) {
      return toolsService.guard(agent, guard);
    },
    register(definition) {
      return toolsService.register(agent, definition);
    },
  });

  const addAgent = ({ id, origin, parentSession }) => {
    const agent = {
      id,
      session: { header: { id, origin, parentSession } },
      ctx: {},
    };
    agent.ctx.tools = scopedTools(agent);
    agents.set(agent, agent);
    return agent;
  };

  const toolsService = {
    getAll(agent) {
      if (agent === undefined) return [...baseTools];
      const layers = restrictions.get(agent) ?? [];
      const inherited = baseTools.filter((definition) =>
        layers.every(
          (layer) =>
            (layer.allow === undefined || layer.allow.includes(definition.name)) &&
            (layer.deny === undefined || !layer.deny.includes(definition.name)),
        ),
      );
      return [...inherited, ...(ownTools.get(agent) ?? [])];
    },
    get(name, agent) {
      return toolsService.getAll(agent).find((definition) => definition.name === name);
    },
    restrict(agent, filter) {
      if (agent === undefined) throw new Error("restrict needs an agent");
      if (filter.allow === undefined && filter.deny === undefined) throw new Error("empty filter");
      const unscoped = new Set(toolsService.getAll().map((tool) => tool.name));
      for (const name of filter.allow ?? []) {
        if (!unscoped.has(name)) throw new Error(`unknown inherited tool: ${name}`);
      }
      const list = restrictions.get(agent) ?? [];
      restrictions.set(agent, list);
      const layer = { ...filter };
      list.push(layer);
      return () => {
        const index = list.indexOf(layer);
        if (index !== -1) list.splice(index, 1);
      };
    },
    register(agent, definition) {
      const list = ownTools.get(agent) ?? [];
      ownTools.set(agent, list);
      if (list.some((item) => item.name === definition.name)) {
        throw new Error(`duplicate agent-scoped tool: ${definition.name}`);
      }
      list.push(definition);
      return () => {
        const index = list.indexOf(definition);
        if (index !== -1) list.splice(index, 1);
      };
    },
    guard(agent, guard) {
      const list = guards.get(agent) ?? [];
      guards.set(agent, list);
      list.push(guard);
      return () => {
        const index = list.indexOf(guard);
        if (index !== -1) list.splice(index, 1);
      };
    },
  };

  const emit = (event, payload) => {
    for (const listener of [...(listeners.get(event) ?? [])]) listener(payload);
  };

  const ctx = {
    logger: {
      warn: (...args) => logs.push(args.map(String).join(" ")),
    },
    tools: toolsService,
    systemPrompt: {
      getSectionOrder(name) {
        if (name !== "PLAN_POLICY") throw new Error(`unexpected section order name: ${name}`);
        return 500;
      },
      section(definition) {
        sections.push(definition);
        const dispose = () => {
          const index = sections.indexOf(definition);
          if (index !== -1) sections.splice(index, 1);
        };
        pluginDisposers.push(dispose);
        return dispose;
      },
    },
    agents: {
      list: () => [...agents.values()],
      get: (id) => [...agents.values()].find((agent) => agent.id === id),
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      listeners.set(event, list);
      list.push(listener);
      const dispose = () => {
        const index = list.indexOf(listener);
        if (index !== -1) list.splice(index, 1);
      };
      pluginDisposers.push(dispose);
      return dispose;
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") pluginDisposers.push(dispose);
      return dispose;
    },
    inject(names, callback) {
      if (names.includes("commands")) callback(ctx);
    },
    get(name) {
      if (name === "userQuestions" && userQuestionsAvailable) {
        return {
          ask: async (request) => {
            questions.push(request);
            const next = askAnswers.shift();
            if (next instanceof Error) throw next;
            if (next === undefined) throw new Error("mock askAnswers is empty");
            return next;
          },
        };
      }
      return undefined;
    },
    commands: {
      register(definition) {
        commands.set(definition.name, definition);
        const dispose = () => commands.delete(definition.name);
        pluginDisposers.push(dispose);
        return dispose;
      },
    },
  };

  const harness = {
    ctx,
    addAgent,
    executed,
    questions,
    askAnswers,
    logs,
    commands,
    get restrictions() {
      return restrictions;
    },
    get guards() {
      return guards;
    },
    get concludedTurns() {
      return concludedTurns;
    },
    setUserQuestions(enabled) {
      userQuestionsAvailable = enabled;
    },
    queueAnswer(id, label) {
      askAnswers.push({ answers: [{ id, selected: [label] }] });
    },
    queueAnswers(response) {
      askAnswers.push(Array.isArray(response) ? { answers: response } : response);
    },
    queueError(error) {
      askAnswers.push(error);
    },
    emit,
    addOwnTool(agent, tool) {
      const list = ownTools.get(agent) ?? [];
      ownTools.set(agent, list);
      list.push(tool);
    },
    visibleNames(agent) {
      return toolsService.getAll(agent).map((tool) => tool.name).sort();
    },
    unscopedNames() {
      return toolsService.getAll().map((tool) => tool.name).sort();
    },
    prompt(agent) {
      return sections
        .slice()
        .sort((left, right) => left.order - right.order)
        .map((section) =>
          typeof section.text === "function" ? section.text({ agent }) : section.text,
        )
        .filter((text) => text !== "")
        .join("\n\n");
    },
    async command(agent, rawInput) {
      const definition = commands.get("focus");
      if (!definition) throw new Error("focus command is not registered");
      return definition.handler({
        id: "command-test",
        agent,
        rawInput,
        attachments: [],
        signal: new AbortController().signal,
      });
    },
    async call(agent, name, args = {}) {
      const exec = {
        agent,
        name,
        callId: `call-${name}`,
        arguments: args,
        signal: new AbortController().signal,
        concludeTurn() {
          concludedTurns += 1;
        },
        deferContext() {},
      };
      for (const guard of [...(guards.get(agent) ?? [])]) {
        const denial = await guard(exec);
        if (denial !== undefined) {
          return {
            blocked: true,
            reason: typeof denial === "string" ? denial : denial.reason,
          };
        }
      }
      const definition = toolsService.get(name, agent);
      if (definition === undefined) return { missing: true };
      if (definition.builtinStub) {
        executed.push({ agentId: agent.id, name, args });
        return { ok: true, stub: true };
      }
      if (typeof definition.execute !== "function") {
        executed.push({ agentId: agent.id, name, args });
        return { ok: true, ownStub: true };
      }
      const value = await definition.execute(args, exec);
      return { ok: true, value };
    },
    dispose() {
      for (const dispose of pluginDisposers.splice(0).reverse()) {
        try {
          dispose();
        } catch (error) {
          logs.push(`dispose failed: ${String(error)}`);
        }
      }
    },
  };
  return harness;
}

export const AGENT_QUESTIONS = {
  start: "focus-start",
  step: "focus-step",
  approveStart: "开始专注",
  cancelStart: "取消",
  approveStep: "批准切换",
  keepStep: "保持当前阶段",
};
