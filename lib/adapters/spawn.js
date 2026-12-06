/**
 * 子代理模型 —— 适配器。
 *
 * ## 它取代的是什么
 *
 * 宿主派生 subagent 时原样继承 lead 的 provider / model / 推理强度
 * （`resolveChildAgentOptions` → `parentAgentOptionsForDelegation`）。本适配器
 * 让**决策模型自己挑**：候选来自宿主已经确认可用的路由，模型选一个，插件在
 * 子代理首次请求前把选择落地。
 *
 * ## 为什么是两个钩子
 *
 * 宿主的派生时序是固定的，而两个「可能有用」的时刻各自缺一半信息：
 *
 *   tools/pre-execute（subagent 调用）
 *     ✓ 拿得到**完整任务**（`arguments.prompt`）
 *     ✗ 子代理还不存在，没有任何对象可以改路由
 *
 *   agent/created（子代理创建完成、首步尚未开始）
 *     ✓ 子代理已经存在，`agent.model.select()` 立刻生效
 *     ✗ 载荷里只有 `agent` 与 `source`，拿不到任务内容
 *
 * 因此以宿主执行 token 关联准备阶段和派发阶段，并在 tools/execute 的异步
 * 上下文内关联 agent/created。无可信 token 的宿主保持继承，不猜测匹配。
 *
 * **必须落在 `agent/created`，不能拖到 `agent/pre-step`**：循环是在**派发
 * pre-step 之前**捕获本步 selection 的（`preStep()` 第一行就是
 * `model.current()`），所以在 pre-step 里 select 只能影响**下一步**。对只跑
 * 一两步的子代理来说，那等于永远不生效。
 *
 * ## 候选从哪来（都不需要用户为本插件配置）
 *
 *   1. 宿主会话的 `subagent/model-selection-policy` 事件里的 `allowedModels`
 *      —— 用户已经在 DSH 设置里配好的、明确授权给子代理的路由；
 *   2. 没有该策略时，退回 `llm.listProviders()` × `llm.listModels()`；
 *   3. 都没有时，至少包含 lead 当前路由（这样模型永远有「继承」这个选项）。
 *
 * ## 三道不介入的边界
 *
 *   1. lead 在派生调用里显式给了 provider/model —— 显式选择永远优先；
 *   2. 候选里只有一条且就是 lead 当前路由 —— 没有可选项，问了也白问；
 *   3. 决策模型判 keep 或降级 —— 插件的判断是优化，不是正确性的必要条件。
 *
 * @module dsh-decision-engine/adapters/spawn
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { protectExplicitSpawn } from "./spawn-context.js";
import { candidateRoutes, effortForScore, isRoute, sameRoute } from "../spawn-model.js";
import { forgetSpawnOverride, spawnOverrideOf } from "../spawn-model-tools.js";
import { sessionEventsOf } from "../session-events.js";

/** 准备结果的存活上限。 */
const PENDING_TTL_MS = 120_000;

/**
 * 挂载子代理模型决策。
 *
 * @param ctx - cordis 插件上下文。
 * @param deps - 运行期依赖。
 * @returns `{ mounted }`。
 */
export function mountSpawnPoint(ctx, deps) {
  const { runner, getConfig, telemetry } = deps;

  // The host supplies an opaque unique symbol to both pipeline stages. A
  // weak key also releases preparations denied before dispatch.
  const prepared = new WeakMap();
  const active = new AsyncLocalStorage();
  const disposedParents = new WeakSet();
  const validToken = (token) => typeof token === "symbol" && Symbol.keyFor(token) === undefined;
  const prepare = (exec, entry) => {
    if (validToken(exec.token)) prepared.set(exec.token, { ...entry, parent: exec.agent, name: exec.name, at: Date.now() });
  };
  const execute = (exec, next) => {
    if (!validToken(exec?.token)) return active.run(undefined, next);
    const entry = prepared.get(exec.token);
    prepared.delete(exec.token);
    if (!entry || entry.parent !== exec.agent || entry.name !== exec.name || disposedParents.has(entry.parent)
      || exec.signal?.aborted || (!entry.explicit && Date.now() - entry.at > PENDING_TTL_MS)) return active.run(undefined, next);
    const scope = { entry, exec, live: true, consumed: false };
    return active.run(scope, () => {
      try {
        const result = next();
        if (result && typeof result.then === "function") return Promise.resolve(result).finally(() => { scope.live = false; });
        scope.live = false;
        return result;
      } catch (error) {
        scope.live = false;
        throw error;
      }
    });
  };
  ctx.on("tools/execute", execute);

  // -------------------------------------------------------- tools/pre-execute
  /**
   * 在一次子代理派生**发出之前**做判断。
   *
   * 这里刻意用 `runner.ask` 而不是自己发请求：超时、冷却、答案校验、遥测、
   * 决策明细全部走同一条链路，与其余决策点完全一致。降级时 `ask` 返回没有
   * `action`，于是子代理原样继承——这就是 fail-open。
   */
  const preExecute = async (exec, next) => {
    try {
      if (exec?.agent === undefined) return next();

      const cfg = getConfig();
      const tools = Array.isArray(cfg.spawnModelTools) ? cfg.spawnModelTools : [];
      if (!tools.includes(exec.name)) return next();

      const args = exec.arguments ?? {};
      const parent = exec.agent;
      const parentId = parent.session?.id;
      if (typeof parentId !== "string" || !validToken(exec.token) || disposedParents.has(parent)) return next();

      // lead 在派生调用里显式给了路由 → 宿主会把它写进子代理 options。
      // 这是优先级最高的一层（模型在工具参数上的直接选择），本插件完全不介入。
      if ([args.provider, args.model, args.reasoning_effort].some((value) => typeof value === "string" && value.trim().length > 0)) {
        prepare(exec, { explicit: true });
        return next();
      }

      // ---- 显式路：lead 用 set_model 指定过 -------------------------------
      //
      // 刻意**不看**决策点的模式：`set_model` 是模型主动调用的工具，它的
      // 效果不该取决于「自动判断」那个开关是 off 还是 enforce。两条路各自
      // 独立，显式选择永远优先。
      const override = spawnOverrideOf(parentId);
      if (override !== undefined) {
        prepare(exec, {
          provider: override.provider,
          model: override.model,
          ...override.effort === undefined ? {} : { effort: override.effort },
          source: "set_model",
          override,
          enforced: true,
        });
        return next();
      }

      // ---- 自动路：决策模型挑选 -------------------------------------------
      if (!runner.participates("spawnModel")) return next();

      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      // 没有 prompt 就没什么可判断的（子代理工具的两个必填参数之一）。
      if (prompt.length === 0) return next();

      const llm = ctx.get?.("llm");
      if (llm === undefined) return next();

      const current = currentRoute(parent);
      const routes = await collectCandidates(ctx, parent, current, cfg);
      // 只有一条且就是 lead 当前路由 → 没有可选项。问一次模型再放弃是纯浪费
      // （与 route 点「下沉目标没配就不判断」同一条规矩）。
      if (routes.length === 0) return next();
      if (routes.length === 1 && sameRoute(routes[0], current)) return next();

      const result = await runner.ask(
        "spawnModel",
        {
          task: prompt.slice(0, Math.max(200, cfg.spawnModelTaskChars ?? 1600)),
          description: typeof args.description === "string" ? args.description : "",
          depth: typeof parent.session?.header?.delegationDepth === "number"
            ? parent.session.header.delegationDepth + 1
            : 1,
          routes,
          current,
          recent: deps.digestRecent(parent.session, cfg.recentMessages, cfg.recentMessageChars),
        },
        // session 只给「决策历史」明细用，不参与裁决。
        { signal: exec.signal, session: parent.session },
      );

      if (result.action?.kind !== "switch") return next();
      const provider = result.action.provider;
      const model = result.action.model;
      if (typeof provider !== "string" || typeof model !== "string") return next();

      // 选中的是 lead 当前路由 = 模型说「继承就好」。不记录、不 select：
      // 那只会多写一条 model/selection 并让会话里凭空出现一条「模型已切换」的
      // 提示。spec 层也有同样的判断，但这里再做一次——即使将来 spec 改了，
      // 这层防御也不会让无意义的 select 发生。
      if (isRoute(current) && provider === current.provider && model === current.model) return next();

      // 推理强度按目标模型**实际公布**的清单取；取不到就省略该字段。
      // 硬塞一个该模型不支持的 id 会让宿主抛 UNSUPPORTED_REASONING_EFFORT，
      // 子代理直接派生失败——那比「用错强度」贵得多。
      let effort;
      try {
        const info = await llm.resolveModelInfo(provider, model, exec.signal);
        effort = effortForScore(info?.reasoning?.efforts, result.action.depth);
      } catch {
        // 查不到元数据 = 这条路由可能压根不可用。不赌，原样继承。
        ctx.logger?.warn?.(
          `dsh-decision-engine: 无法确认 ${provider}/${model} 的模型信息，子代理沿用 lead 的路由`,
        );
        return next();
      }

      prepare(exec, {
        provider,
        model,
        ...effort === undefined ? {} : { effort },
        source: "decision",
        reason: result.action.reason,
        enforced: runner.enforces("spawnModel"),
      });
    } catch (error) {
      telemetry.noteAdapterError("spawnModel", error, ctx);
    }
    return next();
  };

  ctx.on("tools/pre-execute", preExecute);

  // -------------------------------------------------------------- agent/created
  /**
   * 在子代理首步开始**之前**应用选择。
   *
   * `agent/created` 是串行（serial）事件：它返回之后 `ctx.agents.create()` 才
   * 返回，子代理 manager 才把首条 prompt 投进 inbox。所以在这一刻 select 改的
   * 是「第一次请求」用的路由，而不是「下一次」。
   */
  const created = (payload) => {
    try {
      const agent = payload?.agent;
      const session = agent?.session;
      if (session === undefined) return;

      const scope = active.getStore();
      if (!scope?.live || scope.consumed || scope.exec.signal?.aborted || payload.source !== "startup") return;
      const entry = scope.entry;
      const parentId = entry.parent?.session?.id;
      if (typeof parentId !== "string" || session.header?.origin !== "subagent" || session.header.parentSession !== parentId
        || disposedParents.has(entry.parent)) return;
      scope.consumed = true;
      if (entry.source === "set_model" && spawnOverrideOf(parentId) !== entry.override) return;
      if (entry.explicit) {
        protectExplicitSpawn(agent);
        return;
      }

      // observe 只记录（明细里已有），不改路由。`set_model` 永远 enforced。
      if (entry.enforced !== true) {
        ctx.logger?.info?.(
          `dsh-decision-engine: [观察] 子代理 ${session.id} 本应改用 ${entry.provider}/${entry.model}` +
            `${entry.effort === undefined ? "" : ` @ ${entry.effort}`}`,
        );
        return;
      }

      const current = { provider: agent.options?.provider, model: agent.options?.model };
      const currentEffort = agent.options?.reasoningEffort;
      // 路由与强度**都**没变就不必 select：那只会多写一条 `model/selection`，
      // 并让会话里凭空出现一条「模型已切换」的提示。
      //
      // 强度这一半必须与子代理**当前**的 effort 比，不能只看「我们这次有没有
      // 解析出 effort」：解析出 `off` 而子代理本来就是 `off` 时，select 同样
      // 是一次无意义的写入。
      if (sameRoute(current, entry) && (entry.effort ?? undefined) === (currentEffort ?? undefined)) {
        if (entry.source === "set_model") protectExplicitSpawn(agent);
        return;
      }

      if (typeof agent.model?.select !== "function") return;
      agent.model.select({
        provider: entry.provider,
        model: entry.model,
        // 宿主的契约：省略 effort = 跟随适配器默认值，**不**继承上一组的 effort。
        ...entry.effort === undefined ? {} : { reasoningEffort: entry.effort },
      });
      if (entry.source === "set_model") protectExplicitSpawn(agent);
      ctx.logger?.info?.(
        `dsh-decision-engine: 子代理 ${session.id} 路由 ${current.provider ?? "?"}/${current.model ?? "?"} → ` +
          `${entry.provider}/${entry.model}${entry.effort === undefined ? "" : ` @ ${entry.effort}`}` +
          `（来源：${entry.source === "set_model" ? "set_model" : "决策模型"}）`,
      );
    } catch (error) {
      telemetry.noteAdapterError("spawnModel", error, ctx);
    }
  };

  ctx.on("agent/created", created);

  /**
   * 会话销毁后拒绝该父对象上残余的准备结果，并清除显式覆盖。
   */
  const disposed = (payload) => {
    try {
      const sessionId = payload?.agent?.session?.id;
      if (typeof sessionId !== "string") return;
      disposedParents.add(payload.agent);
      forgetSpawnOverride(sessionId);
    } catch {
      /* 清理失败不影响任何裁决 */
    }
  };

  ctx.on("agent/disposed", disposed);

  return { mounted: true };
}

/**
 * 收集候选路由。
 *
 * 两级来源，每级都只用宿主已有的信息：
 *
 *   1. 会话的 `subagent/model-selection-policy`（用户在 DSH 设置里配好的授权路由）；
 *   2. 没有策略时**只保留 lead 当前路由**（= 没有可选项，本点不介入）。
 *
 * 为什么不再默认退回全量枚举：宿主自己的语义是「没有授权策略 = 只允许继承」，
 * 绕过它去枚举全部 provider/model 会把子代理挪到用户没有明确授权的路由上。
 * 确实需要枚举的部署可以显式打开 `spawnModelEnumerateAll`，此时才走
 * `llm.listProviders()` × `llm.listModels()`。
 *
 * @param ctx - 插件上下文（用于 `ctx.get('llm')`）。
 * @param parent - 派生的父 agent。
 * @param current - lead 当前路由。
 * @param cfg - 当前配置。
 * @returns 候选路由数组（可能只含 lead 当前路由）。
 */
async function collectCandidates(ctx, parent, current, cfg) {
  // 1) 宿主授权的子代理路由。
  const allowed = policyRoutes(parent.session);
  if (allowed.length > 0) {
    return withCurrent(candidateRoutes(allowed, cfg.spawnModelMaxCandidates), current);
  }

  // 2) 适配器枚举的真实路由。**仅在显式开启时**：宿主自己的语义是
  //    「没有授权策略 = 只允许继承」，插件绕过它枚举全部模型等于权限扩张。
  const llm = ctx.get?.("llm");
  if (
    cfg.spawnModelEnumerateAll === true
    && llm !== undefined
    && typeof llm.listProviders === "function"
    && typeof llm.listModels === "function"
  ) {
    const enumerated = [];
    try {
      for (const provider of llm.listProviders()) {
        if (typeof provider?.id !== "string" || provider.id.length === 0) continue;
        // 枚举是**尽力而为**：任何一家的失败不该让整份候选清单消失。
        const models = await llm.listModels(provider.id).catch(() => []);
        for (const model of Array.isArray(models) ? models : []) {
          if (typeof model?.id === "string" && model.id.length > 0) {
            enumerated.push({ provider: provider.id, model: model.id });
          }
        }
      }
    } catch {
      /* 枚举失败就退回第 3 级 */
    }
    if (enumerated.length > 0) {
      return withCurrent(candidateRoutes(enumerated, cfg.spawnModelMaxCandidates), current);
    }
  }

  // 3) 至少给「继承」这一个选项。
  return withCurrent([], current);
}

/**
 * 确保候选里含 lead 当前路由。
 *
 * 这一条不能省：模型必须始终能选「就用 lead 那个模型」。若候选里没有它，
 * 最合理的答案（继承）反而成了非法选项，模型只能被迫换一个——那是本适配器
 * 最不该做的事。
 *
 * @param routes - 已规整的候选。
 * @param current - lead 当前路由。
 * @returns 含 current 的候选（current 排在最前）。
 */
function withCurrent(routes, current) {
  if (!isRoute(current)) return routes;
  const rest = routes.filter((route) => !sameRoute(route, current));
  return [{ provider: current.provider, model: current.model }, ...rest];
}

/**
 * 读会话里宿主的子代理路由授权策略。
 *
 * 宿主把这份白名单作为一条 log-only 事件写进会话（`subagent/model-selection-policy`，
 * 不带 `surfaceOp`、不进模型历史）。直接读事件而不是注册同名投影，是因为投影
 * 定义没有公开导出——而事件本身是宿主自己写的、形状稳定。
 *
 * @param session - 父会话。
 * @returns 授权路由数组；没有策略时返回空数组。
 */
function policyRoutes(session) {
  try {
    const events = sessionEventsOf(session);
    // 从后往前找：策略只在会话早期写入一次，但 resume 后可能有更多。
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event?.type !== "subagent/model-selection-policy") continue;
      const allowed = event.data?.allowedModels;
      if (Array.isArray(allowed)) return allowed.filter(isRoute);
    }
  } catch {
    /* 读不到就当没有策略 */
  }
  return [];
}

/**
 * 读一个 agent 当前的生效路由。
 *
 * 最新一次请求 header 优先，其次才是创建时的 options——这正是宿主在派生时
 * 用来填子代理 options 的那份值。
 *
 * @param agent - 宿主 Agent。
 * @returns `{ provider, model }`（可能缺字段）。
 */
function currentRoute(agent) {
  try {
    const config = agent?.session?.requestHeader?.()?.config;
    if (config !== undefined) return { provider: config.provider, model: config.model };
  } catch {
    /* 落到 options */
  }
  return { provider: agent?.options?.provider, model: agent?.options?.model };
}
