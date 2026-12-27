// ==UserScript==
// @name         尾痕 | CatLog Mobile
// @namespace    https://github.com/G-Raser/cat-chat-rescuer
// @version      0.1.9
// @description  Lightweight mobile userscript for exporting the current ChatGPT conversation, displayed thinking traces, or raw JSON.
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @grant        none
// @downloadURL  https://raw.githubusercontent.com/G-Raser/cat-chat-rescuer/main/userscript/catlog-mobile.user.js
// @updateURL    https://raw.githubusercontent.com/G-Raser/cat-chat-rescuer/main/userscript/catlog-mobile.user.js
// @run-at       document-idle
// ==/UserScript==

(() => {
  "use strict";
  if (globalThis.__CATLOG_MOBILE__) return;
  globalThis.__CATLOG_MOBILE__ = true;

  const TYPES = new Set(["thoughts", "reasoning_recap"]);
  // Keep fetch and Response in the same realm on Firefox; no unsafeWindow bridge is needed.
  const pageFetch = globalThis.fetch.bind(globalThis);
  const USER_LABEL_KEY = "catlog-mobile-user-label";
  const ASSISTANT_LABEL_KEY = "catlog-mobile-assistant-label";
  const MODEL_KEY = "catlog-mobile-export-models";
  const POSITION_KEY = "catlog-mobile-anchor-y";
  const EDGE_GAP = 8;
  const DRAG_THRESHOLD = 5;
  let raw = null, data = null, timer = null, started = 0;

  const currentId = () => location.pathname.match(/\/c\/([^/?#]+)/)?.[1]
    || document.querySelector("[data-conversation-id]")?.getAttribute("data-conversation-id")
    || null;
  const projectId = (path = location.pathname) => {
    const parts = path.split("/").filter(Boolean), i = parts.lastIndexOf("g"), value = parts[i + 1];
    return i >= 0 && value?.startsWith("g-p-") ? value : null;
  };

  async function fetchJson(url, headers = {}) {
    const absoluteUrl = new URL(url, location.origin);
    if (absoluteUrl.origin !== location.origin) throw new Error("CatLog: cross-origin URL rejected");
    const res = await pageFetch(absoluteUrl.href, { method: "GET", credentials: "include", cache: "no-store", headers });
    const text = await res.text();
    if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 220)}`.trim());
    try { return JSON.parse(text); }
    catch { throw new Error(`返回内容不是 JSON：${text.slice(0, 100)}`); }
  }

  async function readSession() {
    const session = await fetchJson("/api/auth/session");
    return {
      accessToken: session?.accessToken ?? null,
      accountId: session?.account?.id ?? session?.user?.account_id ?? session?.user?.accountId ?? null
    };
  }

  function headersFor(session, pid = null) {
    const headers = { Accept: "application/json" };
    if (session.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;
    if (session.accountId) headers["ChatGPT-Account-Id"] = session.accountId;
    if (pid) headers["chatgpt-project-id"] = pid;
    return headers;
  }

  function buildPathConversation(cid, metadata, pages) {
    const messages = [], seen = new Set();
    for (const page of pages) for (const message of Array.isArray(page) ? page : []) {
      if (!message?.id || seen.has(message.id)) continue;
      seen.add(message.id); messages.push(message);
    }
    const rootId = `catlog-mobile-root:${cid}`;
    const mapping = { [rootId]: { id: rootId, parent: null, children: messages[0]?.id ? [messages[0].id] : [], message: null } };
    messages.forEach((message, i) => {
      mapping[message.id] = { id: message.id, parent: i ? messages[i - 1].id : rootId, children: i + 1 < messages.length ? [messages[i + 1].id] : [], message };
    });
    const { messages: _m, page_info: _p, mapping: _map, current_node: _c, ...rest } = metadata || {};
    return {
      ...rest,
      conversation_id: rest.conversation_id ?? rest.id ?? cid,
      mapping,
      current_node: messages.at(-1)?.id ?? rootId,
      catchat_api_source: { mode: "paginated_current_path", branch_tree_complete: false, current_path_complete: true, page_count: pages.length, message_count: messages.length }
    };
  }

  async function readPaginated(cid, headers) {
    const encoded = encodeURIComponent(cid);
    let first = null, pageSize = null, lastError = null;
    for (const size of [8, 4, 1]) {
      try {
        const candidate = await fetchJson(`/backend-api/conversations/${encoded}?num_turns=${size}`, headers);
        if (Array.isArray(candidate?.messages)) { first = candidate; pageSize = size; break; }
      } catch (e) { lastError = e; }
    }
    if (!first) throw lastError || new Error("分页入口读取失败");
    const pages = [first.messages], seenCursors = new Set();
    let cursor = first.page_info?.start_cursor ?? null;
    let hasPrevious = Boolean(first.page_info?.has_previous_page), guard = 0;
    while (hasPrevious && cursor && !seenCursors.has(cursor) && guard < 1000) {
      guard += 1; seenCursors.add(cursor);
      const page = await fetchJson(`/backend-api/conversations/${encoded}/messages?before=${encodeURIComponent(cursor)}&num_turns=${pageSize}`, headers);
      if (!Array.isArray(page?.messages)) break;
      pages.unshift(page.messages);
      cursor = page.page_info?.start_cursor ?? null;
      hasPrevious = Boolean(page.page_info?.has_previous_page);
    }
    return buildPathConversation(cid, first, pages);
  }

  async function readConversation() {
    const cid = currentId();
    if (!cid) throw new Error("当前页面没有识别到 conversation ID；请先打开具体对话。");
    const pid = projectId(), session = await readSession(), candidates = [];
    if (pid) candidates.push(headersFor(session, pid));
    candidates.push(headersFor(session));
    let lastError = null;
    for (const headers of candidates) {
      try {
        const conversation = await fetchJson(`/backend-api/conversation/${encodeURIComponent(cid)}`, headers);
        conversation.catchat_api_source = { mode: pid && headers["chatgpt-project-id"] ? "full_project" : "full", branch_tree_complete: true, current_path_complete: true };
        return conversation;
      } catch (e) { lastError = e; }
    }
    for (const headers of candidates) {
      try { return await readPaginated(cid, headers); }
      catch (e) { lastError = e; }
    }
    throw lastError || new Error("ChatGPT conversation API 没有返回可用数据");
  }

  function textValue(v) {
    if (typeof v === "string") return v;
    if (!v || typeof v !== "object") return "";
    for (const k of ["text", "content", "summary", "result", "code"]) if (typeof v[k] === "string") return v[k];
    return "";
  }
  function textContent(c) {
    if (!c || typeof c !== "object") return "";
    const out = [];
    if (Array.isArray(c.parts)) for (const part of c.parts) { const t = textValue(part).trim(); if (t) out.push(t); }
    for (const k of ["text", "content", "summary", "result", "code"]) { const t = textValue(c[k]).trim(); if (t) out.push(t); }
    return [...new Set(out)].join("\n\n").trim();
  }
  function pathToNode(conversation, targetId) {
    const mapping = conversation?.mapping; let id = targetId;
    if (!mapping || !id || !mapping[id]) throw new Error("API JSON 缺少 mapping/目标节点");
    const rev = [], seen = new Set();
    while (id != null) {
      if (seen.has(id)) throw new Error("API 对话树出现循环");
      const node = mapping[id]; if (!node) throw new Error(`API 对话树缺少节点 ${id}`);
      seen.add(id); rev.push(id); id = node.parent;
    }
    return rev.reverse();
  }
  function currentPath(conversation) { return pathToNode(conversation, conversation?.current_node); }
  function messageModelMetadata(message, role) {
    if (role !== "assistant") return {};
    const metadata = message.metadata || {};
    const slug = value => typeof value === "string" ? value.trim().replace(/[\r\n]+/g, " ") || null : null;
    const modelSlug = slug(metadata.model_slug), resolvedModelSlug = slug(metadata.resolved_model_slug);
    const defaultModelSlug = slug(metadata.default_model_slug);
    return { model: resolvedModelSlug || modelSlug, modelSlug, resolvedModelSlug, defaultModelSlug };
  }
  function messageModelMarkdown(message) {
    if (message.role !== "assistant") return "";
    const lines = [`> model: ${message.model || "unknown"}`];
    if (message.modelSlug && message.modelSlug !== message.model) lines.push(`> model_slug: ${message.modelSlug}`);
    if (message.defaultModelSlug && message.defaultModelSlug !== message.model && message.defaultModelSlug !== message.modelSlug) lines.push(`> default_model_slug: ${message.defaultModelSlug}`);
    return lines.join("\n") + "\n\n";
  }
  function visibleMessage(nodeId, node) {
    const message = node?.message; if (!message) return null;
    const role = message.author?.role, type = message.content?.content_type || "unknown";
    if (!["user", "assistant"].includes(role) || TYPES.has(type) || message.metadata?.is_visually_hidden_from_conversation) return null;
    const text = textContent(message.content);
    return text ? { nodeId, role, text, createTime: message.create_time ?? null, ...messageModelMetadata(message, role) } : null;
  }
  function visibleMessagesForPath(conversation, path) {
    const mapping = conversation?.mapping || {};
    return path.map(nodeId => visibleMessage(nodeId, mapping[nodeId])).filter(Boolean);
  }
  function shortPreview(value, max = 32) {
    const text = String(value || "").replace(/\s+/g, " ").trim();
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  }
  function timeValue(value) {
    const n = Number(value); if (Number.isFinite(n)) return n;
    const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : 0;
  }
  function conversationBranches(conversation, currentPathIds) {
    const mapping = conversation?.mapping || {}, currentNode = conversation?.current_node;
    const currentMessages = visibleMessagesForPath(conversation, currentPathIds);
    const currentKey = currentMessages.map(m => m.nodeId).join("|");
    const leaves = Object.entries(mapping).filter(([, node]) => {
      const children = Array.isArray(node?.children) ? node.children.filter(id => mapping[id]) : [];
      return children.length === 0;
    }).map(([nodeId]) => nodeId);
    const candidates = currentNode ? [currentNode, ...leaves.filter(id => id !== currentNode)] : leaves;
    const seen = new Set(), branches = [];
    for (const nodeId of candidates) {
      let path; try { path = pathToNode(conversation, nodeId); } catch { continue; }
      const messages = visibleMessagesForPath(conversation, path), key = messages.map(m => m.nodeId).join("|");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      let divergenceIndex = 0;
      while (divergenceIndex < messages.length && divergenceIndex < currentMessages.length && messages[divergenceIndex].nodeId === currentMessages[divergenceIndex].nodeId) divergenceIndex += 1;
      const divergence = messages[divergenceIndex] || null, last = messages.at(-1) || null;
      branches.push({
        id: nodeId,
        current: key === currentKey,
        messages,
        messageCount: messages.length,
        divergenceIndex,
        divergencePreview: shortPreview(divergence?.text),
        lastPreview: shortPreview(last?.text),
        lastTime: last?.createTime ?? null
      });
    }
    return branches.sort((a, b) => Number(b.current) - Number(a.current) || timeValue(b.lastTime) - timeValue(a.lastTime));
  }
  function thoughtEntries(content) {
    if (!Array.isArray(content?.thoughts)) return [];
    return content.thoughts.map(e => ({ summary: typeof e?.summary === "string" ? e.summary.trim() : "", content: typeof e?.content === "string" ? e.content.trim() : "" })).filter(e => e.summary || e.content);
  }
  function reasoningTitle(metadata) {
    const value = metadata?.reasoning_title;
    return typeof value === "string" ? value.trim() : "";
  }
  function thinkingItem(nodeId, node, pathSet) {
    const message = node?.message; if (!message) return null;
    const contentType = message.content?.content_type || "unknown";
    const m = message.metadata || {}, metadataTitle = reasoningTitle(m);
    if (!TYPES.has(contentType) && !metadataTitle) return null;
    const sourceType = TYPES.has(contentType) ? contentType : "reasoning_title";
    const base = { nodeId, onCurrentPath: pathSet.has(nodeId), sourceType, reasoningTitle: metadataTitle || null, createTime: message.create_time ?? null, turnExchangeId: m.turn_exchange_id ?? null, workingTurnId: m.working_turn_id ?? null, model: m.model_slug ?? m.resolved_model_slug ?? null };
    if (contentType === "thoughts") {
      const entries = thoughtEntries(message.content), withBody = entries.find(e => e.content), first = entries.find(e => e.summary);
      return { ...base, title: withBody?.summary || first?.summary || null, text: [...new Set(entries.map(e => e.content).filter(Boolean))].join("\n\n").trim(), entries };
    }
    if (contentType === "reasoning_recap") {
      return { ...base, title: null, text: typeof message.content?.content === "string" ? message.content.content.trim() : "", entries: [], durationSec: Number.isFinite(m.finished_duration_sec) ? m.finished_duration_sec : null, recapType: m.reasoning_recap_type ?? null };
    }
    return { ...base, title: null, text: "", entries: [] };
  }
  function buildTurns(items) {
    const groups = new Map();
    for (const item of items) {
      const key = item.turnExchangeId || item.workingTurnId || `node:${item.nodeId}`;
      if (!groups.has(key)) groups.set(key, []); groups.get(key).push(item);
    }
    const turns = [];
    for (const [turnId, group] of groups) {
      group.sort((a, b) => (a.createTime ?? 0) - (b.createTime ?? 0));
      const thoughts = group.filter(x => x.sourceType === "thoughts"), recaps = group.filter(x => x.sourceType === "reasoning_recap"), entries = thoughts.flatMap(x => x.entries || []), withBody = entries.find(e => e.content), first = entries.find(e => e.summary), recap = recaps.at(-1) || null;
      const reasoningTitles = [...new Set(group.map(x => x.reasoningTitle).filter(Boolean))];
      turns.push({ turnId, onCurrentPath: group.some(x => x.onCurrentPath), createTime: group[0]?.createTime ?? null, title: withBody?.summary || first?.summary || null, reasoningTitles, text: [...new Set(entries.map(e => e.content).filter(Boolean))].join("\n\n").trim(), summaryOnly: [...new Set(entries.filter(e => !e.content && e.summary).map(e => e.summary))], recapText: recap?.text || null, durationSec: recap?.durationSec ?? null, model: group.find(x => x.model)?.model ?? null });
    }
    return turns.sort((a, b) => (a.createTime ?? 0) - (b.createTime ?? 0));
  }
  function reasoningTitleRecords(turns) {
    return turns.flatMap(turn => (turn.reasoningTitles || []).map(title => ({ turnId: turn.turnId, title, createTime: turn.createTime, model: turn.model, onCurrentPath: turn.onCurrentPath })));
  }  function normalize(conversation) {
    const mapping = conversation?.mapping || {}, path = currentPath(conversation), pathSet = new Set(path), messages = visibleMessagesForPath(conversation, path);
    const items = [];
    for (const [nodeId, node] of Object.entries(mapping)) { const item = thinkingItem(nodeId, node, pathSet); if (item) items.push(item); }
    items.sort((a, b) => (a.createTime ?? 0) - (b.createTime ?? 0));
    const turns = buildTurns(items), currentTurns = turns.filter(t => t.onCurrentPath), reasoningTitles = reasoningTitleRecords(turns), currentReasoningTitles = reasoningTitleRecords(currentTurns);
    const source = conversation.catchat_api_source ?? { mode: "unknown" };
    return {
      title: conversation.title || document.title || "Untitled ChatGPT Conversation",
      conversationId: conversation.conversation_id ?? conversation.id ?? null,
      source,
      messages,
      branches: conversationBranches(conversation, path),
      branchTreeComplete: source?.branch_tree_complete !== false && source?.mode !== "paginated_current_path",
      contentThinkingTurns: turns.filter(t => Boolean(t.text)),
      contentThinkingTurnsOnCurrentPath: currentTurns.filter(t => Boolean(t.text)),
      reasoningTitles,
      reasoningTitlesOnCurrentPath: currentReasoningTitles
    };
  }
  const safeFilename = v => String(v || "chat").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 100) || "chat";
  function timestampIso(value) {
    if (value == null || value === "") return null;
    const n = Number(value), ms = Number.isFinite(n) ? (Math.abs(n) < 1e12 ? n * 1000 : n) : Date.parse(value);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms); return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  function conversationMarkdown(d, includeTimestamps = true, labels = { user: "User", assistant: "Assistant" }, includeModels = true) {
    let md = `---\ntitle: ${JSON.stringify(d.title)}\nconversation_id: ${JSON.stringify(d.conversationId)}\nsource: "chatgpt_conversation_api"\napi_mode: ${JSON.stringify(d.source?.mode || "unknown")}\nuser_label: ${JSON.stringify(labels.user)}\nassistant_label: ${JSON.stringify(labels.assistant)}\nmessage_count: ${d.messages.length}\nthinking_turn_current_path_count: ${d.contentThinkingTurnsOnCurrentPath.length}\nreasoning_title_current_path_count: ${d.reasoningTitlesOnCurrentPath.length}\ntimestamps_included: ${includeTimestamps}\n---\n\n# ${d.title}\n\n`;
    d.messages.forEach((m, i) => {
      md += `## ${m.role === "user" ? labels.user : labels.assistant}｜${String(i + 1).padStart(4, "0")}\n\n`;
      const ts = includeTimestamps ? timestampIso(m.createTime) : null; if (ts) md += `> time: ${ts}\n\n`;
      if (includeModels) md += messageModelMarkdown(m);
      md += `${m.text}\n\n`;
    });
    return md;
  }
  function branchMarkdown(d, branch, includeTimestamps = true, labels = { user: "User", assistant: "Assistant" }, includeModels = true) {
    const messages = branch?.messages || [];
    let md = `---\ntitle: ${JSON.stringify(d.title)}\nconversation_id: ${JSON.stringify(d.conversationId)}\nsource: "chatgpt_conversation_api"\napi_mode: ${JSON.stringify(d.source?.mode || "unknown")}\nbranch_node: ${JSON.stringify(branch?.id || null)}\nbranch_current: ${Boolean(branch?.current)}\nmessage_count: ${messages.length}\nuser_label: ${JSON.stringify(labels.user)}\nassistant_label: ${JSON.stringify(labels.assistant)}\ntimestamps_included: ${includeTimestamps}\n---\n\n# ${d.title}\n\n`;
    messages.forEach((m, i) => {
      md += `## ${m.role === "user" ? labels.user : labels.assistant}｜${String(i + 1).padStart(4, "0")}\n\n`;
      const ts = includeTimestamps ? timestampIso(m.createTime) : null; if (ts) md += `> time: ${ts}\n\n`;
      if (includeModels) md += messageModelMarkdown(m);
      md += `${m.text}\n\n`;
    });
    return md;
  }
  function thinkingMarkdown(d, includeTimestamps = true) {
    const summaries = d.contentThinkingTurnsOnCurrentPath || [], titles = d.reasoningTitlesOnCurrentPath || [];
    let md = `---\nconversation_title: ${JSON.stringify(d.title)}\nconversation_id: ${JSON.stringify(d.conversationId)}\nsource: "chatgpt_conversation_api"\napi_mode: ${JSON.stringify(d.source?.mode || "unknown")}\nthinking_summary_count: ${summaries.length}\nreasoning_title_count: ${titles.length}\ntimestamps_included: ${includeTimestamps}\n---\n\n# ${d.title}｜思考轨迹\n\n> 范围：当前分支｜思考摘要 ${summaries.length}｜思考标题 ${titles.length}｜时间戳：${includeTimestamps ? "是" : "否"}\n\n`;
    md += `## 思考摘要\n\n`;
    summaries.forEach((t, i) => {
      const title = t.title || t.summaryOnly?.[0] || t.recapText || `思考回合 ${i + 1}`;
      md += `### ${String(i + 1).padStart(4, "0")}｜${title}\n\n`;
      if (t.text) md += `${t.text}\n\n`;
      if (t.recapText && t.recapText !== title) md += `- ${t.recapText}\n`;
      else if (Number.isFinite(t.durationSec)) md += `- Worked for ${t.durationSec}s\n`;
      if (t.model) md += `- model: ${t.model}\n`;
      const ts = includeTimestamps ? timestampIso(t.createTime) : null; if (ts) md += `- time: ${ts}\n`;
      md += "\n";
    });
    md += `## 思考标题\n\n`;
    titles.forEach((item, i) => {
      md += `### ${String(i + 1).padStart(4, "0")}｜${item.title}\n\n`;
      if (item.model) md += `- model: ${item.model}\n`;
      const ts = includeTimestamps ? timestampIso(item.createTime) : null; if (ts) md += `- time: ${ts}\n`;
      md += "\n";
    });
    return md;
  }
  function exportLabels() {
    return {
      user: localStorage.getItem(USER_LABEL_KEY)?.trim() || "User",
      assistant: localStorage.getItem(ASSISTANT_LABEL_KEY)?.trim() || "Assistant"
    };
  }
  function base() { return `catlog-mobile-${new Date().toISOString().slice(0, 10)}-${safeFilename(data?.title)}-${data?.conversationId || "unknown"}`; }
  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type })), a = document.createElement("a");
    a.href = url; a.download = name; a.style.display = "none"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function status(text, error = false) { const el = document.getElementById("catlog-mobile-status"); if (el) { el.textContent = text; el.style.color = error ? "#ffb3b3" : "#d7cced"; } }
  function enable(on) { for (const id of ["catlog-mobile-chat-md", "catlog-mobile-thinking-md", "catlog-mobile-raw"]) { const el = document.getElementById(id); if (el) el.disabled = !on; } }
  function selectedBranch() {
    const id = document.getElementById("catlog-mobile-branch-select")?.value;
    return data?.branches?.find(branch => branch.id === id) || null;
  }
  function refreshBranchStatus() {
    const box = document.getElementById("catlog-mobile-branch-box"), select = document.getElementById("catlog-mobile-branch-select");
    const button = document.getElementById("catlog-mobile-branch-md"), info = document.getElementById("catlog-mobile-branch-status");
    if (!box || !select || !button || !info) return;
    if (!data) { box.hidden = true; button.disabled = true; return; }
    box.hidden = false; select.innerHTML = "";
    if (!data.branchTreeComplete) {
      select.disabled = true; button.disabled = true;
      info.textContent = "当前只读到当前路径，隐藏分支不可用；需要 full / full_project。";
      return;
    }
    const branches = Array.isArray(data.branches) ? data.branches : [], hidden = branches.filter(branch => !branch.current);
    branches.forEach((branch, index) => {
      const option = document.createElement("option");
      option.value = branch.id;
      option.textContent = `${branch.current ? "当前" : `隐藏 ${index}`} · ${branch.messageCount} 条 · ${branch.lastPreview || branch.divergencePreview || "无预览"}`;
      select.appendChild(option);
    });
    if (!hidden.length) {
      select.disabled = true; button.disabled = true; info.textContent = "完整树已读取，暂未发现其他可恢复聊天分支。"; return;
    }
    select.disabled = false;
    const preferred = hidden.slice().sort((a, b) => b.messageCount - a.messageCount)[0];
    select.value = preferred.id; button.disabled = false;
    const update = () => {
      const branch = selectedBranch(); if (!branch) return;
      const split = branch.divergenceIndex > 0 ? `前 ${branch.divergenceIndex} 条相同` : "从开头不同";
      info.textContent = `${branch.current ? "当前分支" : "可恢复隐藏分支"}｜${branch.messageCount} 条｜${split}｜末尾：${branch.lastPreview || "无预览"}`;
    };
    select.onchange = update; update();
  }
  function stopTimer() { if (timer) clearInterval(timer); timer = null; }
  function startTimer() { stopTimer(); started = Date.now(); timer = setInterval(() => status(`读取中 · ${Math.floor((Date.now() - started) / 1000)}s`), 1000); }
  async function read() {
    raw = data = null; enable(false); refreshBranchStatus(); startTimer(); status("读取中 · 0s");
    try {
      raw = await readConversation(); data = normalize(raw); stopTimer();
      const hidden = data.branches?.filter(branch => !branch.current).length || 0;
      status(`已读｜正文 ${data.messages.length}｜隐藏分支 ${hidden}｜思考摘要 ${data.contentThinkingTurnsOnCurrentPath.length}｜思考标题 ${data.reasoningTitlesOnCurrentPath.length}｜${data.source?.mode || "unknown"}`);
      enable(true); refreshBranchStatus();
    } catch (e) { stopTimer(); raw = data = null; enable(false); refreshBranchStatus(); status(`读取失败：${e?.message || e}`, true); }
  }

  function storedAnchor() {
    const rawValue = localStorage.getItem(POSITION_KEY);
    if (rawValue == null || rawValue === "") return null;
    const value = Number(rawValue);
    return Number.isFinite(value) ? value : null;
  }
  function clampAnchor(value) {
    return Math.min(Math.max(44, value), Math.max(44, window.innerHeight - 44));
  }
  function clampTop(value, height) {
    const max = Math.max(EDGE_GAP, window.innerHeight - Math.max(44, height) - EDGE_GAP);
    return Math.min(Math.max(EDGE_GAP, value), max);
  }
  function placeUi(launcher, panel, anchorValue, persist = false) {
    const anchor = clampAnchor(Number.isFinite(Number(anchorValue)) ? Number(anchorValue) : window.innerHeight * 0.5);
    const launcherHeight = launcher.offsetHeight || 62;
    launcher.style.top = `${Math.round(clampTop(anchor - launcherHeight / 2, launcherHeight))}px`;
    launcher.style.bottom = "auto";
    if (!panel.hidden) {
      const panelHeight = panel.offsetHeight || Math.min(window.innerHeight * 0.72, 560);
      panel.style.top = `${Math.round(clampTop(anchor - panelHeight / 2, panelHeight))}px`;
      panel.style.bottom = "auto";
      panel.style.transform = "none";
    }
    if (persist) localStorage.setItem(POSITION_KEY, String(Math.round(anchor)));
    return anchor;
  }
  function bindVerticalDrag(handle, launcher, panel, getAnchor, setAnchor, ignoreInteractive = false) {
    let drag = null, suppressClick = false;
    handle.addEventListener("pointerdown", (e) => {
      if (e.button > 0) return;
      if (ignoreInteractive && e.target.closest("button,input,select,a,label,details,summary")) return;
      drag = { id: e.pointerId, startY: e.clientY, startAnchor: getAnchor(), moved: false };
      handle.setPointerCapture?.(e.pointerId);
    });
    handle.addEventListener("pointermove", (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const delta = e.clientY - drag.startY;
      if (!drag.moved && Math.abs(delta) < DRAG_THRESHOLD) return;
      drag.moved = true;
      e.preventDefault();
      setAnchor(drag.startAnchor + delta, false);
    }, { passive: false });
    const finish = (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const moved = drag.moved;
      handle.releasePointerCapture?.(e.pointerId);
      drag = null;
      if (moved) {
        setAnchor(getAnchor(), true);
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
      }
    };
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("click", (e) => {
      if (!suppressClick) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
  }

  function mount() {
    if (document.getElementById("catlog-mobile-launcher")) return;
    const style = document.createElement("style");
    style.textContent = `
#catlog-mobile-launcher{
  position:fixed;right:-8px;top:50%;bottom:auto;
  z-index:2147483647;width:38px;height:62px;border:1px solid rgba(205,185,255,.45);
  border-radius:12px 0 0 12px;padding:0 10px 0 5px;color:#f7f3fb;
  background:rgba(27,22,38,.92);box-shadow:0 8px 24px rgba(0,0,0,.32);
  font:650 12px/1.05 system-ui,sans-serif;writing-mode:vertical-rl;letter-spacing:1px;
  touch-action:none;cursor:ns-resize
}
#catlog-mobile-launcher[hidden]{display:none!important}
#catlog-mobile-panel{
  position:fixed;right:8px;top:50%;bottom:auto;transform:none;z-index:2147483647;
  width:min(286px,calc(100vw - 42px));max-height:min(72dvh,560px);overflow:auto;
  padding:12px;border:1px solid rgba(205,185,255,.28);border-radius:15px;color:#f7f3fb;
  background:rgba(20,16,29,.96);box-shadow:0 18px 48px rgba(0,0,0,.45);
  backdrop-filter:blur(16px);font:13px/1.4 system-ui,sans-serif
}
#catlog-mobile-panel[hidden]{display:none!important}
#catlog-mobile-panel *{box-sizing:border-box}
.catlog-mobile-head{display:flex;align-items:center;gap:8px;margin-bottom:9px;touch-action:none;cursor:ns-resize}
.catlog-mobile-head-main{min-width:0;margin-right:auto}.catlog-mobile-head-actions{display:flex;gap:5px;flex:0 0 auto}
.catlog-mobile-title{font-weight:750}.catlog-mobile-version{color:#aa9fba;font-size:10px}
#catlog-mobile-panel .catlog-mobile-head-actions button{width:32px;min-height:32px;padding:0;border-radius:999px;font-size:17px;line-height:1}
#catlog-mobile-hide{background:rgba(255,255,255,.045)!important;color:#d8cfdf!important}
.catlog-mobile-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px}.catlog-mobile-grid .wide{grid-column:1/-1}
#catlog-mobile-panel button{min-height:38px;border:1px solid rgba(255,255,255,.12);border-radius:9px;padding:8px 9px;color:#f7f3fb;background:rgba(255,255,255,.06);font:inherit}
#catlog-mobile-panel button:disabled{opacity:.4}
#catlog-mobile-read{background:rgba(151,116,218,.22)!important;border-color:rgba(194,166,255,.34)!important}
.catlog-mobile-option{display:flex;align-items:center;gap:7px;margin:9px 0 2px;color:#cfc5dc;font-size:12px}
.catlog-mobile-labels{margin-top:8px;border-top:1px solid rgba(255,255,255,.08);padding-top:7px}
.catlog-mobile-labels summary{cursor:pointer;color:#cfc5dc;font-size:12px}
.catlog-mobile-label-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-top:7px}
.catlog-mobile-label-grid label{display:grid;gap:4px;color:#aaa0b8;font-size:10px}
.catlog-mobile-label-grid input{width:100%;min-width:0;border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:7px 8px;background:rgba(0,0,0,.18);color:#f7f3fb;font:12px/1.2 system-ui,sans-serif}
.catlog-mobile-label-grid button{grid-column:1/-1;min-height:34px!important;font-size:11px!important}
.catlog-mobile-branch-box{display:grid;gap:6px;margin-top:9px;padding:8px;border:1px solid rgba(205,185,255,.16);border-radius:10px;background:rgba(151,116,218,.08)}
.catlog-mobile-branch-box[hidden]{display:none!important}
.catlog-mobile-branch-title{font-weight:700;font-size:11px}.catlog-mobile-branch-note{color:#aaa0b8;font-size:10px}
#catlog-mobile-branch-select{width:100%;min-width:0;border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:7px 8px;background:rgba(0,0,0,.18);color:#f7f3fb;font:11px/1.25 system-ui,sans-serif}
#catlog-mobile-branch-md{min-height:34px!important;font-size:11px!important}
#catlog-mobile-branch-status{padding:6px 7px;border-radius:8px;background:rgba(0,0,0,.14);color:#cfc5dc;font-size:10px;line-height:1.35;overflow-wrap:anywhere}
#catlog-mobile-status{min-height:36px;margin-top:9px;padding:7px 8px;border-radius:9px;background:rgba(0,0,0,.18);color:#d7cced;overflow-wrap:anywhere;font-size:11px}`;
    document.documentElement.appendChild(style);

    const launcher = document.createElement("button");
    launcher.id = "catlog-mobile-launcher";
    launcher.type = "button";
    launcher.textContent = "尾痕";
    launcher.title = "打开 CatLog；上下拖动可移动";
    document.documentElement.appendChild(launcher);

    const panel = document.createElement("section");
    panel.id = "catlog-mobile-panel";
    panel.hidden = true;
    panel.innerHTML = `<div class="catlog-mobile-head"><div class="catlog-mobile-head-main"><div class="catlog-mobile-title">尾痕 | CatLog Mobile</div><div class="catlog-mobile-version">0.1.9 · 当前对话</div></div><div class="catlog-mobile-head-actions"><button id="catlog-mobile-collapse" type="button" title="缩到右边" aria-label="缩到右边">−</button><button id="catlog-mobile-hide" type="button" title="本页隐藏；下次进入会自动显示" aria-label="本页隐藏；下次进入会自动显示">×</button></div></div><div class="catlog-mobile-grid"><button class="wide" id="catlog-mobile-read" type="button">读取当前对话</button><button id="catlog-mobile-chat-md" type="button" disabled>聊天 MD</button><button id="catlog-mobile-thinking-md" type="button" disabled>思考 MD</button><button class="wide" id="catlog-mobile-raw" type="button" disabled>Raw JSON</button></div><div id="catlog-mobile-branch-box" class="catlog-mobile-branch-box" hidden><div><div class="catlog-mobile-branch-title">分支抢救</div><div class="catlog-mobile-branch-note">从完整 mapping 导出官端当前没有展示的聊天支线</div></div><select id="catlog-mobile-branch-select"></select><button id="catlog-mobile-branch-md" type="button" disabled>导出选中分支 MD</button><div id="catlog-mobile-branch-status"></div></div><label class="catlog-mobile-option"><input id="catlog-mobile-timestamps" type="checkbox" checked><span>导出时间戳</span></label><label class="catlog-mobile-option"><input id="catlog-mobile-models" type="checkbox" checked><span>导出模型型号</span></label><details class="catlog-mobile-labels"><summary>导出称呼</summary><div class="catlog-mobile-label-grid"><label><span>人类名</span><input id="catlog-mobile-user-label" maxlength="40" placeholder="User"></label><label><span>AI名</span><input id="catlog-mobile-assistant-label" maxlength="40" placeholder="Assistant"></label><button id="catlog-mobile-label-reset" type="button">恢复 User / Assistant</button></div></details><div id="catlog-mobile-status">尚未读取</div>`;
    document.documentElement.appendChild(panel);

    let anchor = storedAnchor() ?? window.innerHeight * 0.5;
    const setAnchor = (value, persist = false) => {
      anchor = placeUi(launcher, panel, value, persist);
    };
    const openPanel = () => {
      panel.hidden = false;
      launcher.hidden = true;
      requestAnimationFrame(() => setAnchor(anchor, false));
    };
    const collapsePanel = () => {
      panel.hidden = true;
      launcher.hidden = false;
      requestAnimationFrame(() => setAnchor(anchor, false));
    };
    const hideForPage = () => {
      panel.hidden = true;
      launcher.hidden = true;
    };

    launcher.addEventListener("click", openPanel);
    panel.querySelector("#catlog-mobile-collapse").addEventListener("click", (e) => { e.stopPropagation(); collapsePanel(); });
    panel.querySelector("#catlog-mobile-hide").addEventListener("click", (e) => { e.stopPropagation(); hideForPage(); });
    bindVerticalDrag(launcher, launcher, panel, () => anchor, setAnchor, false);
    bindVerticalDrag(panel.querySelector(".catlog-mobile-head"), launcher, panel, () => anchor, setAnchor, true);
    setAnchor(anchor, false);

    window.addEventListener("resize", () => {
      if (launcher.hidden && panel.hidden) return;
      requestAnimationFrame(() => setAnchor(anchor, true));
    });

    panel.querySelector("#catlog-mobile-read").onclick = read;
    const userLabelInput = panel.querySelector("#catlog-mobile-user-label");
    const assistantLabelInput = panel.querySelector("#catlog-mobile-assistant-label");
    const syncLabels = () => {
      userLabelInput.value = localStorage.getItem(USER_LABEL_KEY)?.trim() || "";
      assistantLabelInput.value = localStorage.getItem(ASSISTANT_LABEL_KEY)?.trim() || "";
    };
    syncLabels();
    userLabelInput.onchange = () => {
      const value = userLabelInput.value.trim();
      value ? localStorage.setItem(USER_LABEL_KEY, value) : localStorage.removeItem(USER_LABEL_KEY);
      syncLabels();
    };
    assistantLabelInput.onchange = () => {
      const value = assistantLabelInput.value.trim();
      value ? localStorage.setItem(ASSISTANT_LABEL_KEY, value) : localStorage.removeItem(ASSISTANT_LABEL_KEY);
      syncLabels();
    };
    panel.querySelector("#catlog-mobile-label-reset").onclick = () => {
      localStorage.removeItem(USER_LABEL_KEY);
      localStorage.removeItem(ASSISTANT_LABEL_KEY);
      syncLabels();
    };
    const modelCheckbox = panel.querySelector("#catlog-mobile-models");
    modelCheckbox.checked = localStorage.getItem(MODEL_KEY) !== "0";
    modelCheckbox.onchange = () => localStorage.setItem(MODEL_KEY, modelCheckbox.checked ? "1" : "0");
    panel.querySelector("#catlog-mobile-chat-md").onclick = () => data && download(`${base()}.md`, conversationMarkdown(data, panel.querySelector("#catlog-mobile-timestamps").checked, exportLabels(), modelCheckbox.checked), "text/markdown;charset=utf-8");
    panel.querySelector("#catlog-mobile-thinking-md").onclick = () => data && download(`${base()}-thinking-current.md`, thinkingMarkdown(data, panel.querySelector("#catlog-mobile-timestamps").checked), "text/markdown;charset=utf-8");
    panel.querySelector("#catlog-mobile-raw").onclick = () => raw && download(`${base()}.raw.json`, JSON.stringify(raw, null, 2), "application/json;charset=utf-8");
    panel.querySelector("#catlog-mobile-branch-md").onclick = () => {
      const branch = selectedBranch(); if (!data || !branch) return;
      const index = Math.max(1, data.branches.findIndex(item => item.id === branch.id) + 1);
      download(`${base()}-branch-${String(index).padStart(2, "0")}-recovered.md`, branchMarkdown(data, branch, panel.querySelector("#catlog-mobile-timestamps").checked, exportLabels(), modelCheckbox.checked), "text/markdown;charset=utf-8");
    };
  }

  mount();
  new MutationObserver(() => { if (!document.getElementById("catlog-mobile-launcher")) mount(); }).observe(document.documentElement, { childList: true, subtree: true });
})();
