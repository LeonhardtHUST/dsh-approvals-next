/**
 * 侧边栏「审批」面板（全局审批收件箱）的客户端契约。
 *
 * 防的是这几类错：
 *   1. 侧边栏入口与主面板用了不同的 id —— 点了入口落到未注册的面板。
 *   2. 角标与列表不同源，或者 0 条时还画一个红点。
 *   3. 跨会话列表把「来源会话 / 子智能体」藏起来，用户不知道自己在批准谁。
 *   4. 批准 / 拒绝的请求体与票据对不上，或者子智能体票据还能点「总是允许」。
 *   5. 空态 / 队列关闭 / 读取失败都渲染成一片空白。
 *   6. 英文界面残留中文。
 */

process.env.TZ = "Asia/Shanghai";

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clientLifecycle } from "./helpers/client-lifecycle.js";

const CJK = /[一-鿿　-〿＀-￯]/;
let loadSeq = 0;

const sessionsSnapshot = {
  ids: ["session-a", "session-b"],
  byId: {
    "session-a": { displayTitle: "整理发布清单" },
    "session-b": { displayTitle: "修复构建脚本" },
  },
};
const useSessions = (selector) => selector(sessionsSnapshot);

/**
 * 有状态的最小 React 桩：useState 跨渲染保留、useEffect 按依赖执行。
 *
 * 为什么不能像部分老用例那样把 setState 写成空函数：这个面板的**全部行为**
 * 都在「订阅 store → 取数 → 重绘 → 提交 → 再取数」这条链上，setter 不生效
 * 等于把要测的东西全测没了。
 */
function createReact() {
  const states = [];
  const refs = [];
  let renderIndex = 0;
  let stateCursor = 0;
  let refCursor = 0;
  const effectSlots = [];
  let effectCursor = 0;
  let pending = [];
  const react = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity) };
    },
    useState(initial) {
      const index = stateCursor++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], (next) => {
        const value = typeof next === "function" ? next(states[index]) : next;
        if (!Object.is(value, states[index])) states[index] = value;
      }];
    },
    useRef(value) {
      const index = refCursor++;
      if (!(index in refs)) refs[index] = { current: value };
      return refs[index];
    },
    useCallback(fn) { return fn; },
    useMemo(fn) { return fn(); },
    useEffect(fn, deps) {
      const index = effectCursor++;
      const previous = effectSlots[index];
      const same = previous !== undefined && deps !== undefined && previous.deps !== undefined
        && deps.length === previous.deps.length && deps.every((value, i) => Object.is(value, previous.deps[i]));
      if (same) return;
      effectSlots[index] = { deps };
      pending.push(fn);
    },
  };
  const render = (component, props) => {
    stateCursor = 0;
    refCursor = 0;
    effectCursor = 0;
    pending = [];
    renderIndex += 1;
    const tree = component(props);
    const effects = pending;
    pending = [];
    return { tree, effects, renderIndex };
  };
  /** Rendered effect cleanups; tests use this to prove unmount stops the poll. */
  const cleanups = [];
  const unmountComponents = () => {
    while (cleanups.length) {
      try { cleanups.pop()(); } catch { /* 组件已卸载 */ }
    }
  };
  return { react, render, states, cleanups, unmountComponents };
}

function textOf(node, out = []) {
  if (node === null || node === undefined || node === false) return out;
  if (typeof node === "string" || typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const child of node) textOf(child, out); return out; }
  if (typeof node === "object") {
    for (const value of Object.values(node.props ?? {})) {
      if (typeof value === "string" && ["value", "placeholder", "aria-label", "title"].includes(value)) out.push(value);
    }
    for (const child of node.children ?? []) textOf(child, out);
  }
  return out;
}

function nodesOf(node, predicate, out = []) {
  if (node === null || node === undefined || node === false) return out;
  if (Array.isArray(node)) { for (const child of node) nodesOf(child, predicate, out); return out; }
  if (typeof node === "object") {
    if (predicate(node)) out.push(node);
    for (const child of node.children ?? []) nodesOf(child, predicate, out);
  }
  return out;
}

const buttonsOf = (tree) => nodesOf(tree, (node) => node.type === "button");
const buttonText = (button) => textOf(button).join("").trim();

/** 等待 Promise 链（fetch → publish → 重绘）落地；不依赖真实定时器。 */
async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

/**
 * 加载客户端 bundle，并保留插件生命周期（不像 applyClientForRender 那样立刻
 * dispose：dispose 会把 hostOpenSession 清空，正是「打开会话」用例要测的东西）。
 */
async function loadClient({ lang = "zh", status = {}, pending = [], enabled = true, postFails = false, postHangs = false, tabsAvailable = true } = {}) {
  const source = readFileSync(new URL("../lib/client.js", import.meta.url), "utf8");
  loadSeq += 1;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(`${source}\n// approvals-panel-${loadSeq}\n`, "utf8").toString("base64")}`;

  const registrations = [];
  const opened = [];
  const requests = [];
  const pollers = new Map();
  const deadlines = new Map();
  let timerSeq = 0;
  const server = { pending: pending.map((item) => ({ ...item })), enabled, postFails, postHangs, failGet: false };
  // 右侧栏标签页类型注册表：动态插件通过 ctx.get("sidebarRightTabs") 拿到它。
  const tabs = { definition: null, disposed: false, available: tabsAvailable,
    register(definition) { tabs.definition = definition; return () => { tabs.disposed = true; }; } };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const text = String(url);
    const method = init?.method ?? "GET";
    requests.push({ url: text, method, body: init?.body });
    if (text.includes("/approvals")) {
      if (method === "POST") {
        if (server.postHangs) {
          return new Promise((resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
          });
        }
        if (server.postFails) return { ok: false, status: 500, text: async () => JSON.stringify({ error: "fixture" }) };
        const body = JSON.parse(init.body);
        const index = server.pending.findIndex((item) => item.id === body.id);
        if (index < 0) return { ok: false, status: 404, text: async () => JSON.stringify({ error: "unknown request or action" }) };
        server.pending.splice(index, 1);
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, id: body.id, action: body.action }) };
      }
      if (server.failGet) return { ok: false, status: 500, text: async () => JSON.stringify({ error: "fixture" }) };
      return { ok: true, status: 200, text: async () => JSON.stringify({ enabled: server.enabled, pending: server.pending }) };
    }
    // apply 的 reconcile / 启动读取：返回最小 status。
    return { ok: true, status: 200, text: async () => JSON.stringify(status) };
  };

  globalThis.window = {
    setInterval: (fn, delay) => { timerSeq += 1; pollers.set(timerSeq, { fn, delay }); return timerSeq; },
    clearInterval: (handle) => { pollers.delete(handle); },
    setTimeout: (fn, delay) => { timerSeq += 1; deadlines.set(timerSeq, { fn, delay }); return timerSeq; },
    clearTimeout: (handle) => { deadlines.delete(handle); },
    addEventListener: () => {},
    removeEventListener: () => {},
    __ModuleLoader__: {
      load({ factory }) {
        const reactRuntime = createReact();
        const bundle = factory((name) => {
          if (name === "react") return reactRuntime.react;
          throw new Error(`unexpected require: ${name}`);
        });
        const lifecycle = clientLifecycle();
        const ctx = {
          logger: { info() {}, warn() {} },
          locale: {
            register: () => () => {},
            getSnapshot: () => ({ active: lang, locales: [], revision: 1 }),
            subscribe: () => () => {},
          },
          slots: {
            inject(_slot, callback) {
              const dispose = callback();
              return () => { try { dispose?.(); } catch { /* 忽略 */ } };
            },
            register(meta, component) {
              registrations.push({ meta, component });
              return () => {};
            },
          },
          get(name) {
            if (name === "uiWorkspace") return { openSession: (id) => { opened.push(id); } };
            if (name === "sidebarRightTabs") return tabs.available ? tabs : undefined;
            return undefined;
          },
          on() {},
          effect: lifecycle.effect,
        };
        bundle.apply(ctx);
        globalThis.__clientRuntime = { ...reactRuntime, lifecycle };
      },
    },
  };

  try {
    await import(dataUrl);
    await new Promise((resolve) => setTimeout(resolve, 20));
  } catch (error) {
    globalThis.fetch = originalFetch;
    throw error;
  }
  const restoreFetch = () => { globalThis.fetch = originalFetch; };
  return {
    registrations, opened, requests, server, pollers, deadlines, tabs,
    runtime: globalThis.__clientRuntime,
    poll: () => { for (const { fn } of pollers.values()) void fn(); },
    fireDeadlines: () => { for (const { fn } of deadlines.values()) void fn(); },
    unmount: () => {
      globalThis.__clientRuntime.lifecycle.dispose();
      restoreFetch();
    },
  };
}

function registrationsOf(client) {
  const def = client.tabs.definition;
  const body = client.registrations.find((item) => item.meta?.name === "sidebar.right.pane.tab" && item.meta?.key === def?.id);
  const title = client.registrations.find((item) => item.meta?.name === "sidebar.right.pane.tab.title" && item.meta?.key === def?.id);
  return { def, body, title };
}

/** 渲染一个组件，跑完首次 effect，并把异步取数落地。 */
async function mount(client, component, props) {
  const runtime = client.runtime;
  let rendered = runtime.render(component, props);
  for (const effect of rendered.effects) {
    const cleanup = effect();
    if (typeof cleanup === "function") runtime.cleanups.push(cleanup);
  }
  await flush();
  rendered = runtime.render(component, props);
  for (const effect of rendered.effects) {
    const cleanup = effect();
    if (typeof cleanup === "function") runtime.cleanups.push(cleanup);
  }
  return rendered.tree;
}

const ticket = (over = {}) => ({
  id: "ticket-1",
  sessionId: "session-a",
  tool: "bash",
  summary: "rm -rf build",
  explanation: "宿主审批不可用，需要你决定这次调用是否放行。",
  environment: { cwd: "/workspace", sandbox: "workspace-write" },
  createdAt: Date.now() - 5000,
  expiresAt: Date.now() + 600000,
  ...over,
});

const childTicket = (over = {}) => ticket({
  id: "ticket-child",
  sessionId: "session-child",
  rootSessionId: "session-a",
  requesterName: "worker/nested",
  summary: "write release notes",
  ...over,
});

test("审批以右侧栏标签页类型注册，正文/标题槽位共用类型 id", async () => {
  const client = await loadClient();
  const { def, body, title } = registrationsOf(client);
  assert.ok(def, "必须注册右侧栏标签页类型");
  assert.equal(def.kind, "decisionEngineApprovals");
  assert.equal(def.priority, "extension");
  assert.equal(typeof def.title, "function");
  assert.equal(def.title(), "审批");
  assert.equal(def.guide?.length, 1, "「开始」页必须有一张审批卡片");
  assert.equal(def.guide[0].title(), "审批");
  assert.match(def.guide[0].description(), /待审批/);
  assert.equal(typeof def.guide[0].icon, "function");
  assert.ok(body, "必须注册右侧栏标签页正文");
  assert.ok(title, "必须注册右侧栏标签页标题");
  assert.equal(body.meta.locale, "decisionEngine");
  assert.equal(title.meta.locale, "decisionEngine");
  // 放置位置必须是右侧栏：左侧入口与中央 main 面板都不应再注册。
  assert.equal(client.registrations.some((item) => item.meta?.name === "sidebar.panellist" && item.meta?.id === def.id), false);
  assert.equal(client.registrations.some((item) => item.meta?.name === "main" && item.meta?.key === def.id), false);
  client.unmount();
  assert.equal(client.tabs.disposed, true, "插件卸载时标签页类型也要撤销");
});

test("英文界面下标签页标题与「开始」页卡片也是英文", async () => {
  const client = await loadClient({ lang: "en" });
  const { def } = registrationsOf(client);
  assert.equal(def.title(), "Approvals");
  assert.equal(def.guide[0].title(), "Approvals");
  assert.match(def.guide[0].description(), /pending approvals/i);
  client.unmount();
});

test("右侧栏注册表晚到时重试注册，不阻塞插件 apply", async () => {
  const client = await loadClient({ tabsAvailable: false });
  assert.equal(client.tabs.definition, null, "服务尚未出现时不应注册");
  client.tabs.available = true;
  client.fireDeadlines(); // 触发 1 秒重试
  assert.ok(client.tabs.definition, "注册表出现后应完成注册");
  assert.equal(client.tabs.definition.kind, "decisionEngineApprovals");
  client.unmount();
});

test("「开始」页图标显示跨会话待审批数量，0 条时不画", async () => {
  const client = await loadClient({ pending: [ticket(), childTicket()] });
  const { def } = registrationsOf(client);
  const runtime = client.runtime;
  let rendered = runtime.render(def.guide[0].icon, { size: 16 });
  for (const effect of rendered.effects) effect();
  await flush();
  rendered = runtime.render(def.guide[0].icon, { size: 16 });
  assert.match(textOf(rendered.tree).join(""), /2/);
  client.unmount();

  const empty = await loadClient({ pending: [] });
  const emptyIcon = registrationsOf(empty).def.guide[0].icon;
  const emptyRuntime = empty.runtime;
  let emptyRender = emptyRuntime.render(emptyIcon, { size: 16 });
  for (const effect of emptyRender.effects) effect();
  await flush();
  emptyRender = emptyRuntime.render(emptyIcon, { size: 16 });
  assert.doesNotMatch(textOf(emptyRender.tree).join(""), /\d/, "0 条时不应该出现数字角标");
  empty.unmount();
});

test("右侧栏标签标题显示当前待审数量", async () => {
  const client = await loadClient({ pending: [ticket(), childTicket()] });
  const { title } = registrationsOf(client);
  const tree = await mount(client, title.component, { sessionId: "session-a" });
  const text = textOf(tree).join("");
  assert.match(text, /审批/);
  assert.match(text, /2/);
  client.unmount();

  const empty = await loadClient({ pending: [] });
  const emptyTitle = registrationsOf(empty).title;
  const emptyText = textOf(await mount(empty, emptyTitle.component, { sessionId: "session-a" })).join("");
  assert.match(emptyText, /审批/);
  assert.doesNotMatch(emptyText, /\d/);
  empty.unmount();
});

test("右侧栏面板列出跨会话待审批项，并标明来源会话与子智能体", async () => {
  const client = await loadClient({ pending: [ticket(), childTicket()] });
  const { body } = registrationsOf(client);
  const tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  const text = textOf(tree).join("\n");
  assert.match(text, /rm -rf build/);
  assert.match(text, /write release notes/);
  assert.match(text, /整理发布清单/, "own ticket 应显示来源会话标题");
  assert.match(text, /worker\/nested/, "子智能体票据应显示发起者");
  assert.match(text, /来源会话：整理发布清单/, "子智能体票据应显示根会话标题");
  assert.match(text, /跨会话汇总/, "应说明决定只作用于来源会话");
  client.unmount();
});

test("批准只提交一次、带上票据 id 与动作，并从列表里移除", async () => {
  const client = await loadClient({ pending: [ticket()] });
  const { body } = registrationsOf(client);
  const runtime = client.runtime;
  let tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  const approve = buttonsOf(tree).find((button) => buttonText(button) === "批准本次调用");
  assert.ok(approve, "应渲染批准按钮");
  approve.props.onClick();
  await flush();
  const posts = client.requests.filter((request) => request.method === "POST");
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].body), { id: "ticket-1", action: "approve" });
  tree = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  assert.doesNotMatch(textOf(tree).join("\n"), /rm -rf build/, "已处理的票据不应留在列表里");
  client.unmount();
});

test("拒绝与总是允许走各自的 action；子智能体票据没有总是允许", async () => {
  const client = await loadClient({ pending: [ticket(), childTicket()] });
  const { body } = registrationsOf(client);
  const runtime = client.runtime;
  let tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  const labels = buttonsOf(tree).map(buttonText);
  assert.ok(labels.includes("拒绝本次调用"));
  assert.ok(labels.includes("总是允许"));
  assert.equal(labels.filter((label) => label === "总是允许").length, 1, "子票没有 always");
  const reject = buttonsOf(tree).find((button) => buttonText(button) === "拒绝本次调用");
  reject.props.onClick();
  await flush();
  const posts = client.requests.filter((request) => request.method === "POST");
  assert.deepEqual(JSON.parse(posts[0].body), { id: "ticket-1", action: "reject" });
  tree = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  const remaining = buttonsOf(tree).map(buttonText);
  assert.equal(remaining.filter((label) => label === "总是允许").length, 0, "剩下的子票不允许 always");
  assert.equal(remaining.filter((label) => label === "批准本次调用").length, 1);
  client.unmount();
});

test("打开会话跳到来源会话：子票跳根会话，本会话票据跳自己", async () => {
  const client = await loadClient({ pending: [ticket(), childTicket()] });
  const { body } = registrationsOf(client);
  const tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  const openers = buttonsOf(tree).filter((button) => buttonText(button) === "打开会话");
  assert.equal(openers.length, 2);
  openers[0].props.onClick();
  openers[1].props.onClick();
  assert.deepEqual(client.opened, ["session-a", "session-a"]);
  client.unmount();
});

test("空态、队列关闭与读取失败都有可读文案", async () => {
  const empty = await loadClient({ pending: [] });
  const emptyBody = registrationsOf(empty).body;
  const emptyText = textOf(await mount(empty, emptyBody.component, { sessionId: "session-a", useSessions })).join("\n");
  assert.match(emptyText, /没有待审批的调用/);
  empty.unmount();

  const disabled = await loadClient({ pending: [ticket()], enabled: false });
  const disabledBody = registrationsOf(disabled).body;
  const disabledText = textOf(await mount(disabled, disabledBody.component, { sessionId: "session-a", useSessions })).join("\n");
  assert.match(disabledText, /审批队列未启用/);
  assert.doesNotMatch(disabledText, /rm -rf build/, "队列关闭时不应显示任何票据");
  disabled.unmount();
});

test("刷新按钮重新读取列表，轮询也会取数", async () => {
  const client = await loadClient({ pending: [ticket()] });
  const { body } = registrationsOf(client);
  const runtime = client.runtime;
  let tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  const reads = () => client.requests.filter((request) => request.method === "GET" && request.url.includes("/approvals")).length;
  const before = reads();
  client.poll();
  await flush();
  assert.ok(reads() > before, "轮询应重新请求 /approvals");
  tree = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  const refresh = buttonsOf(tree).find((button) => buttonText(button) === "刷新");
  assert.ok(refresh);
  refresh.props.onClick();
  await flush();
  assert.ok(reads() > before + 1);
  client.unmount();
});

test("组件卸载后停止轮询，不留下空转的定时器", async () => {
  const client = await loadClient({ pending: [ticket()] });
  const { body } = registrationsOf(client);
  await mount(client, body.component, { sessionId: "session-a", useSessions });
  assert.ok(client.pollers.size > 0, "挂载后应启动轮询");
  client.runtime.unmountComponents();
  assert.equal(client.pollers.size, 0, "最后一个订阅者离开后应清掉轮询定时器");
  client.unmount();
});

test("读取失败显示重试提示", async () => {
  const client = await loadClient({ pending: [] });
  const { body } = registrationsOf(client);
  globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => JSON.stringify({ error: "fixture" }) });
  const tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  const text = textOf(tree).join("\n");
  assert.match(text, /暂时无法读取待审批的调用/);
  client.unmount();
  globalThis.fetch = undefined;
});

test("英文界面不残留中文（列表态与空态）", async () => {
  // 英文用例的会话标题与模型理由用英文夹具：宿主数据/模型原文不归界面词典管。
  const englishTicket = ticket({ summary: "rm -rf build", explanation: "Host approval is unavailable; decide whether this call may run." });
  const englishChild = childTicket({ summary: "write release notes", explanation: "Host approval is unavailable; decide whether this call may run." });
  const englishSessions = (selector) => selector({
    ids: ["session-a", "session-b"],
    byId: {
      "session-a": { displayTitle: "Release checklist" },
      "session-b": { displayTitle: "Fix build scripts" },
    },
  });
  const client = await loadClient({ lang: "en", pending: [englishTicket, englishChild] });
  const { body } = registrationsOf(client);
  const tree = await mount(client, body.component, { sessionId: "session-a", useSessions: englishSessions });
  const text = textOf(tree).join("\n");
  assert.doesNotMatch(text, CJK, `英文界面出现中文：${text.slice(0, 400)}`);
  assert.match(text, /Pending approvals/);
  assert.match(text, /Source session: Release checklist/);
  assert.match(text, /Session: Release checklist/);
  client.unmount();

  const empty = await loadClient({ lang: "en", pending: [] });
  const emptyBody = registrationsOf(empty).body;
  const emptyText = textOf(await mount(empty, emptyBody.component, { sessionId: "session-a", useSessions: englishSessions })).join("\n");
  assert.doesNotMatch(emptyText, CJK, `英文空态出现中文：${emptyText}`);
  empty.unmount();
});

test("连续点击批准只发出一次 POST", async () => {
  const client = await loadClient({ pending: [ticket()] });
  const { body } = registrationsOf(client);
  const runtime = client.runtime;
  const tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  const approve = buttonsOf(tree).find((button) => buttonText(button) === "批准本次调用");
  approve.props.onClick();
  approve.props.onClick();
  await flush();
  assert.equal(client.requests.filter((request) => request.method === "POST").length, 1);
  const after = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  assert.doesNotMatch(textOf(after).join("\n"), /rm -rf build/);
  client.unmount();
});

test("动作失败保留票据并提示未确认；回读成功后再清除提示", async () => {
  const client = await loadClient({ pending: [ticket()], postFails: true });
  const { body } = registrationsOf(client);
  const runtime = client.runtime;
  let tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  // 让动作后的自动回读也失败：否则一次成功的回读会立刻清掉提示。
  client.server.failGet = true;
  const approve = buttonsOf(tree).find((button) => buttonText(button) === "批准本次调用");
  approve.props.onClick();
  await flush();
  tree = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  let text = textOf(tree).join("\n");
  assert.match(text, /未能确认审批结果/, "未确认的动作必须提示用户");
  assert.match(text, /rm -rf build/, "未确认时不能把票据从前端列表移除");
  assert.equal(client.server.postFails, true);
  assert.equal(client.requests.filter((request) => request.method === "POST").length, 1);

  client.server.failGet = false;
  client.server.postFails = false;
  const refresh = buttonsOf(tree).find((button) => buttonText(button) === "刷新");
  refresh.props.onClick();
  await flush();
  tree = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  text = textOf(tree).join("\n");
  assert.doesNotMatch(text, /未能确认审批结果/, "成功回读后旧提示不应继续留着");
  client.unmount();
});

test("POST 超时后释放提交态并提示未确认，不会永久禁用按钮", async () => {
  const client = await loadClient({ pending: [ticket()], postHangs: true });
  const { body } = registrationsOf(client);
  const runtime = client.runtime;
  let tree = await mount(client, body.component, { sessionId: "session-a", useSessions });
  // 动作后的自动回读也让它失败，提示才留得住（成功回读会清除提示）。
  client.server.failGet = true;
  const approve = buttonsOf(tree).find((button) => buttonText(button) === "批准本次调用");
  approve.props.onClick();
  await flush();
  tree = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  assert.match(textOf(tree).join("\n"), /正在提交审批…/, "提交中应显示进度");

  client.fireDeadlines(); // 触发 10 秒 POST 超时，abort 在途请求
  await flush();
  tree = runtime.render(body.component, { sessionId: "session-a", useSessions }).tree;
  const text = textOf(tree).join("\n");
  assert.doesNotMatch(text, /正在提交审批…/, "超时后必须释放提交态");
  assert.match(text, /未能确认审批结果/, "超时按「未确认」处理，不宣称成功");
  assert.match(text, /rm -rf build/, "未确认时票据仍留在列表");
  client.unmount();
});
