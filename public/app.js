const DATA_URL = "./codex-token-usage.json";

const metricLabels = {
  total_tokens: "总 token",
  input_tokens: "输入 token",
  cached_input_tokens: "缓存输入",
  output_tokens: "输出 token",
  reasoning_output_tokens: "推理 token",
};

const colors = [
  "#2563eb",
  "#059669",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
  "#be123c",
  "#4d7c0f",
  "#9333ea",
  "#0f766e",
  "#64748b",
];

const state = {
  data: null,
  granularity: "day",
  groupBy: "project",
  metric: "total_tokens",
  range: "all",
  query: "",
};

const els = {
  generatedAt: document.querySelector("#generatedAt"),
  sourceStats: document.querySelector("#sourceStats"),
  groupBy: document.querySelector("#groupBy"),
  metric: document.querySelector("#metric"),
  range: document.querySelector("#range"),
  query: document.querySelector("#query"),
  chart: document.querySelector("#chart"),
  chartTitle: document.querySelector("#chartTitle"),
  chartSubtitle: document.querySelector("#chartSubtitle"),
  rankTitle: document.querySelector("#rankTitle"),
  rankSubtitle: document.querySelector("#rankSubtitle"),
  breakdown: document.querySelector("#breakdown"),
  tableSubtitle: document.querySelector("#tableSubtitle"),
  detailRows: document.querySelector("#detailRows"),
  tooltip: document.querySelector("#tooltip"),
  kpiTotal: document.querySelector("#kpiTotal"),
  kpiInput: document.querySelector("#kpiInput"),
  kpiOutput: document.querySelector("#kpiOutput"),
  kpiScope: document.querySelector("#kpiScope"),
};

function numberValue(value) {
  const n = Number(value || 0);
  return Number.isFinite(n) ? n : 0;
}

function formatNumber(value) {
  return Math.round(numberValue(value)).toLocaleString("zh-CN");
}

function compactNumber(value) {
  const n = numberValue(value);
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return `${Math.round(n)}`;
}

function formatDateTime(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function formatFullDate(value) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function pad2(value) {
  return String(value).padStart(2, "0");
}

function dayKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function monthKey(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

function weekStart(date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const mondayOffset = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - mondayOffset);
  return start;
}

function bucketKey(timestamp, granularity) {
  const date = new Date(timestamp);
  if (granularity === "month") return monthKey(date);
  if (granularity === "week") return dayKey(weekStart(date));
  return dayKey(date);
}

function bucketLabel(key, granularity) {
  if (granularity === "month") return key;
  const date = new Date(`${key}T00:00:00`);
  const month = pad2(date.getMonth() + 1);
  const day = pad2(date.getDate());
  return granularity === "week" ? `${month}/${day} 周` : `${month}/${day}`;
}

function groupKey(record) {
  return state.groupBy === "conversation" ? record.sessionId : record.projectPath || record.projectName;
}

function groupName(record) {
  return state.groupBy === "conversation" ? record.conversationTitle : record.projectName;
}

function tokenValue(record, metric = state.metric) {
  return numberValue(record.tokens?.[metric]);
}

function allTokens(records, field) {
  return records.reduce((sum, record) => sum + numberValue(record.tokens?.[field]), 0);
}

function recordsInScope() {
  const records = state.data?.records || [];
  if (records.length === 0) return [];

  const query = state.query.trim().toLowerCase();
  const latest = records.reduce((max, record) => {
    const time = new Date(record.timestamp).getTime();
    return Number.isFinite(time) && time > max ? time : max;
  }, 0);
  const rangeDays = state.range === "all" ? 0 : Number(state.range);
  const cutoff = rangeDays ? latest - rangeDays * 24 * 60 * 60 * 1000 : 0;

  return records.filter((record) => {
    const time = new Date(record.timestamp).getTime();
    if (cutoff && time < cutoff) return false;
    if (!query) return true;
    const haystack = [
      record.projectName,
      record.projectPath,
      record.conversationTitle,
      record.sessionId,
      record.model,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

function aggregate(records) {
  const buckets = new Map();
  const groups = new Map();

  for (const record of records) {
    const bucket = bucketKey(record.timestamp, state.granularity);
    const gKey = groupKey(record);
    const gName = groupName(record);
    const value = tokenValue(record);

    if (!buckets.has(bucket)) buckets.set(bucket, new Map());
    const bucketGroups = buckets.get(bucket);
    bucketGroups.set(gKey, {
      key: gKey,
      name: gName,
      value: numberValue(bucketGroups.get(gKey)?.value) + value,
    });

    if (!groups.has(gKey)) {
      groups.set(gKey, {
        key: gKey,
        name: gName,
        value: 0,
      });
    }
    groups.get(gKey).value += value;
  }

  const bucketList = [...buckets.entries()]
    .map(([key, groupMap]) => ({
      key,
      label: bucketLabel(key, state.granularity),
      groups: groupMap,
      total: [...groupMap.values()].reduce((sum, item) => sum + item.value, 0),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));

  const groupList = [...groups.values()].sort((a, b) => b.value - a.value);

  return { bucketList, groupList };
}

function conversationRows(records) {
  const rows = new Map();
  for (const record of records) {
    const key = record.sessionId;
    if (!rows.has(key)) {
      rows.set(key, {
        sessionId: record.sessionId,
        conversationTitle: record.conversationTitle,
        projectName: record.projectName,
        projectPath: record.projectPath,
        lastAt: record.timestamp,
        turns: 0,
        tokens: {
          total_tokens: 0,
          input_tokens: 0,
          cached_input_tokens: 0,
          output_tokens: 0,
          reasoning_output_tokens: 0,
        },
      });
    }

    const row = rows.get(key);
    row.turns += 1;
    if (new Date(record.timestamp) > new Date(row.lastAt)) row.lastAt = record.timestamp;
    for (const field of Object.keys(row.tokens)) {
      row.tokens[field] += numberValue(record.tokens?.[field]);
    }
  }

  return [...rows.values()].sort((a, b) => b.tokens.total_tokens - a.tokens.total_tokens);
}

function renderKpis(records) {
  const projects = new Set(records.map((record) => record.projectPath || record.projectName));
  const sessions = new Set(records.map((record) => record.sessionId));
  els.kpiTotal.textContent = compactNumber(allTokens(records, "total_tokens"));
  els.kpiInput.textContent = compactNumber(allTokens(records, "input_tokens"));
  els.kpiOutput.textContent = compactNumber(allTokens(records, "output_tokens"));
  els.kpiScope.textContent = `${projects.size} / ${sessions.size}`;
}

function svgEl(name, attrs = {}) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, value);
  }
  return node;
}

function showTooltip(html, event) {
  els.tooltip.innerHTML = html;
  els.tooltip.style.display = "block";
  const padding = 14;
  const rect = els.tooltip.getBoundingClientRect();
  let left = event.clientX + padding;
  let top = event.clientY + padding;
  if (left + rect.width > window.innerWidth) left = event.clientX - rect.width - padding;
  if (top + rect.height > window.innerHeight) top = event.clientY - rect.height - padding;
  els.tooltip.style.left = `${Math.max(8, left)}px`;
  els.tooltip.style.top = `${Math.max(8, top)}px`;
}

function hideTooltip() {
  els.tooltip.style.display = "none";
}

function renderChart(bucketList, groupList) {
  els.chart.innerHTML = "";
  const width = Math.max(720, els.chart.clientWidth || 900);
  const height = 330;
  const margin = { top: 14, right: 18, bottom: 46, left: 66 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, role: "img" });

  if (bucketList.length === 0) {
    els.chart.innerHTML = '<div class="empty">没有匹配的数据</div>';
    return;
  }

  const topGroups = groupList.slice(0, 10);
  const topKeys = new Set(topGroups.map((item) => item.key));
  const visibleGroups = [...topGroups];
  if (groupList.length > topGroups.length) {
    visibleGroups.push({ key: "__other", name: "其他", value: 0 });
  }

  const bucketTotals = bucketList.map((bucket) => {
    let total = 0;
    for (const item of bucket.groups.values()) total += item.value;
    return total;
  });
  const maxTotal = Math.max(...bucketTotals, 1);
  const step = innerWidth / bucketList.length;
  const barWidth = Math.max(3, Math.min(42, step * 0.68));
  const xOffset = (step - barWidth) / 2;

  for (let i = 0; i <= 4; i += 1) {
    const y = margin.top + innerHeight - (innerHeight * i) / 4;
    const line = svgEl("line", {
      class: "grid-line",
      x1: margin.left,
      x2: width - margin.right,
      y1: y,
      y2: y,
    });
    svg.appendChild(line);

    const label = svgEl("text", {
      x: margin.left - 10,
      y: y + 4,
      "text-anchor": "end",
      fill: "#667085",
      "font-size": "11",
    });
    label.textContent = compactNumber((maxTotal * i) / 4);
    svg.appendChild(label);
  }

  bucketList.forEach((bucket, bucketIndex) => {
    const x = margin.left + bucketIndex * step + xOffset;
    let yCursor = margin.top + innerHeight;
    const values = [];
    let otherValue = 0;

    for (const item of bucket.groups.values()) {
      if (topKeys.has(item.key)) values.push(item);
      else otherValue += item.value;
    }
    if (otherValue > 0) values.push({ key: "__other", name: "其他", value: otherValue });
    values.sort((a, b) => visibleGroups.findIndex((g) => g.key === a.key) - visibleGroups.findIndex((g) => g.key === b.key));

    values.forEach((item) => {
      const h = Math.max(1, (item.value / maxTotal) * innerHeight);
      yCursor -= h;
      const color = colors[Math.max(0, visibleGroups.findIndex((g) => g.key === item.key)) % colors.length];
      const rect = svgEl("rect", {
        class: "bar-segment",
        x,
        y: yCursor,
        width: barWidth,
        height: h,
        fill: color,
        rx: Math.min(3, barWidth / 2),
      });
      rect.addEventListener("mousemove", (event) => {
        showTooltip(
          `<strong>${bucket.label}</strong><br>${item.name}<br>${metricLabels[state.metric]}：${formatNumber(item.value)}`,
          event,
        );
      });
      rect.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(rect);
    });

    const labelEvery = Math.max(1, Math.ceil(bucketList.length / 9));
    if (bucketIndex % labelEvery === 0 || bucketIndex === bucketList.length - 1) {
      const label = svgEl("text", {
        x: x + barWidth / 2,
        y: height - 18,
        "text-anchor": "middle",
        fill: "#667085",
        "font-size": "11",
      });
      label.textContent = bucket.label;
      svg.appendChild(label);
    }
  });

  const xAxis = svgEl("line", {
    x1: margin.left,
    x2: width - margin.right,
    y1: margin.top + innerHeight,
    y2: margin.top + innerHeight,
    stroke: "#b8c2cc",
  });
  svg.appendChild(xAxis);
  els.chart.appendChild(svg);

  const legend = document.createElement("div");
  legend.className = "legend";
  visibleGroups.forEach((item, index) => {
    const legendItem = document.createElement("span");
    legendItem.className = "legend-item";
    legendItem.innerHTML = `<span class="swatch" style="background:${colors[index % colors.length]}"></span><span>${escapeHtml(item.name)}</span>`;
    legend.appendChild(legendItem);
  });
  els.chart.appendChild(legend);
}

function renderBreakdown(groupList) {
  els.breakdown.innerHTML = "";
  if (groupList.length === 0) {
    els.breakdown.innerHTML = '<div class="empty">没有匹配的数据</div>';
    return;
  }

  const maxValue = Math.max(...groupList.map((item) => item.value), 1);
  groupList.slice(0, 14).forEach((item, index) => {
    const row = document.createElement("div");
    row.className = "rank-row";
    const color = colors[index % colors.length];
    row.innerHTML = `
      <div class="rank-name" title="${escapeAttr(item.name)}">${escapeHtml(item.name)}</div>
      <div class="rank-value">${compactNumber(item.value)}</div>
      <div class="rank-bar"><div class="rank-fill" style="width:${(item.value / maxValue) * 100}%;background:${color}"></div></div>
    `;
    els.breakdown.appendChild(row);
  });
}

function renderTable(records) {
  const rows = conversationRows(records).slice(0, 100);
  els.detailRows.innerHTML = "";

  if (rows.length === 0) {
    els.detailRows.innerHTML = '<tr><td class="empty" colspan="9">没有匹配的数据</td></tr>';
    return;
  }

  for (const row of rows) {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td class="conversation">${escapeHtml(row.conversationTitle)}</td>
      <td class="path" title="${escapeAttr(row.projectPath)}">${escapeHtml(row.projectName)}</td>
      <td class="num">${formatNumber(row.tokens.total_tokens)}</td>
      <td class="num">${formatNumber(row.tokens.input_tokens)}</td>
      <td class="num">${formatNumber(row.tokens.cached_input_tokens)}</td>
      <td class="num">${formatNumber(row.tokens.output_tokens)}</td>
      <td class="num">${formatNumber(row.tokens.reasoning_output_tokens)}</td>
      <td class="num">${formatNumber(row.turns)}</td>
      <td>${formatDateTime(row.lastAt)}</td>
    `;
    els.detailRows.appendChild(tr);
  }
}

function escapeHtml(value = "") {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(value = "") {
  return escapeHtml(value).replaceAll("'", "&#39;");
}

function render() {
  const records = recordsInScope();
  const { bucketList, groupList } = aggregate(records);
  const dimension = state.groupBy === "conversation" ? "对话" : "项目";

  renderKpis(records);
  els.chartTitle.textContent = `${metricLabels[state.metric]}趋势`;
  els.chartSubtitle.textContent = `${bucketList.length} 个时间段，按${dimension}堆叠`;
  els.rankTitle.textContent = `${dimension}排行`;
  els.rankSubtitle.textContent = `按${metricLabels[state.metric]}排序`;
  els.tableSubtitle.textContent = `${conversationRows(records).length} 个对话，显示前 100 个`;
  renderChart(bucketList, groupList);
  renderBreakdown(groupList);
  renderTable(records);
}

function wireControls() {
  document.querySelectorAll("[data-granularity]").forEach((button) => {
    button.addEventListener("click", () => {
      state.granularity = button.dataset.granularity;
      document.querySelectorAll("[data-granularity]").forEach((item) => {
        item.classList.toggle("is-active", item === button);
      });
      render();
    });
  });

  els.groupBy.addEventListener("change", () => {
    state.groupBy = els.groupBy.value;
    render();
  });
  els.metric.addEventListener("change", () => {
    state.metric = els.metric.value;
    render();
  });
  els.range.addEventListener("change", () => {
    state.range = els.range.value;
    render();
  });
  els.query.addEventListener("input", () => {
    state.query = els.query.value;
    render();
  });
  window.addEventListener("resize", () => render());
}

async function init() {
  wireControls();
  try {
    const response = await fetch(`${DATA_URL}?t=${Date.now()}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.data = await response.json();
    const generated = state.data.generatedAt ? formatFullDate(state.data.generatedAt) : "-";
    els.generatedAt.textContent = `生成：${generated}`;
    els.sourceStats.textContent = `${state.data.source?.filesScanned || 0} 个 session 文件`;
    render();
  } catch (error) {
    els.generatedAt.textContent = "未生成数据";
    els.sourceStats.textContent = "";
    els.chart.innerHTML = `<div class="empty">请先运行 npm run refresh，然后刷新页面。${escapeHtml(error.message)}</div>`;
    els.breakdown.innerHTML = '<div class="empty">暂无数据</div>';
    els.detailRows.innerHTML = '<tr><td class="empty" colspan="9">暂无数据</td></tr>';
  }
}

init();
