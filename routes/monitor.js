/**
 * file-monitor/routes/monitor.js
 *
 * 提供 UI 页面渲染和 SSE 实时推送事件端点。
 */

// ── 鉴权辅助函数 ──

/** 从请求中提取 Bearer token（优先 header，fallback query param） */
function extractToken(c) {
  const authHeader = c.req.header("Authorization") || "";
  if (authHeader.startsWith("Bearer ")) return authHeader.slice(7);
  return c.req.query("token") || "";
}

/** 验证或设置鉴权 token：首次页面加载时捕获 token，后续 API 请求校验匹配 */
function verifyOrSetAuth(ctx, c) {
  const token = extractToken(c);
  const api = ctx._fileMonitorApi;
  if (!api || !api.verifyAuth) return true; // API 尚未就绪，放行
  if (!api._authToken) {
    // 首次加载：捕获 token（如果有），无条件放行
    if (token) api.setAuthToken(token);
    return true;
  }
  // 已有 token：校验匹配
  return api.verifyAuth(token);
}


// ── 客户端 JavaScript（独立的字符串，避免模板嵌套冲突）──

const CLIENT_JS = `
const BASE = 'API_BASE_PLACEHOLDER';
const HANA_TOKEN = window.__HANA_TOKEN__ || '';
const IS_WIDGET = WIDGET_PLACEHOLDER;
// 多选过滤：types/sources/categories/agents 各自为 Set，跨维度 AND
var activeFilters = { types: new Set(), sources: new Set(), categories: new Set(), agents: new Set() };
let lastEventId = 0;
let eventCount = 0;
let _pollTimer = null;

// 带鉴权的 fetch 封装（Bearer token + cookie 双通道）
function authFetch(url, options) {
  options = options || {};
  options.headers = options.headers || {};
  if (HANA_TOKEN) {
    options.headers['Authorization'] = 'Bearer ' + HANA_TOKEN;
  }
  options.credentials = 'include';
  return fetch(url, options);
}

function escapeHtml(text) {
  const d = document.createElement('div');
  d.textContent = text;
  return d.innerHTML;
}

// 事件委托：从 DOM 获取路径后复制
function handleCopyClick(event) {
  event.stopPropagation();
  var btn = event.currentTarget;
  var li = btn.closest('.event-item');
  var path = li ? li.dataset.fullPath : null;
  if (!path) return;
  copyToClipboard(path, btn);
}

// 核心复制逻辑：Clipboard API 优先，execCommand 兜底
function copyToClipboard(path, btn) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(path).then(function() {
      btn.classList.add('copied');
      setTimeout(function() { btn.classList.remove('copied'); }, 1500);
      showToast('✔ 已复制路径');
    }).catch(function() {
      fallbackCopy(path, btn);
    });
  } else {
    fallbackCopy(path, btn);
  }
}

// 已废弃的 execCommand 方式，仅作兜底
function fallbackCopy(text, btn) {
  var ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    btn.classList.add('copied');
    setTimeout(function() { btn.classList.remove('copied'); }, 1500);
    showToast('✔ 已复制路径');
  } catch(e) {
    showToast('复制失败，手动复制吧');
  }
  document.body.removeChild(ta);
}

function timeAgo(iso) {
  const diff = Date.now() - new Date(iso).getTime();
  const sec = Math.floor(diff / 1000);
  if (sec < 5) return '刚刚';
  if (sec < 60) return sec + '秒前';
  const min = Math.floor(sec / 60);
  if (min < 60) return min + '分钟前';
  const h = Math.floor(min / 60);
  return h + '小时前';
}

function dotColor(eventType) {
  const map = { change: '#f59e0b', rename: '#8b5cf6', add: '#22c55e', unlink: '#ef4444', addDir: '#22c55e', unlinkDir: '#ef4444' };
  return map[eventType] || '#6b7280';
}

function badgeStyle(eventType) {
  const map = {
    change: 'color:#f59e0b;background:#fef3c7;',
    rename: 'color:#8b5cf6;background:#ede9fe;',
    add: 'color:#22c55e;background:#dcfce7;',
    unlink: 'color:#ef4444;background:#fee2e2;',
    addDir: 'color:#22c55e;background:#dcfce7;',
    unlinkDir: 'color:#ef4444;background:#fee2e2;',
  };
  return map[eventType] || 'color:#6b7280;background:#f3f4f6;';
}

function renderEvent(evt) {
  const li = document.createElement('li');
  li.className = 'event-item';
  li.dataset.type = evt.eventType || 'unknown';
  li.dataset.source = evt.source || 'assistant';
  li.dataset.id = evt.id;
  if (evt.softwareCategory) li.dataset.category = evt.softwareCategory;
  if (evt.agentName) li.dataset.agent = evt.agentName;
  const dot = '<span class="event-dot" style="background:' + dotColor(evt.eventType) + '"></span>';
  
  // 路径显示：优先使用 displayPath，fallback 到旧格式
  var displayPath = evt.displayPath || evt.relativePath;
  var fullPath = evt.filePath || '';
  if (!displayPath) {
    // 旧格式 fallback：文件名 + 缩短的目录
    displayPath = evt.fileName || '';
    if (evt.dirName) {
      var shortDir = evt.dirName.replace(/^.*[/\\\\]/, './\\u2026/');
      displayPath += ' \\u00b7 ' + shortDir;
    }
  }
  
  // 复制按钮：完整路径存在 data-path，由事件委托处理
  if (evt.filePath) {
    li.dataset.fullPath = evt.filePath;
  }
  var copyBtn = '<button class="copy-btn" title="\u590d\u5236\u5b8c\u6574\u8def\u5f84"><svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg></button>';
  
  const typeBadge = '<span class="event-type-badge" style="' + badgeStyle(evt.eventType) + '">' + escapeHtml(evt.eventLabel) + '</span>';
  
  // 来源标签：用户 / 软件子类别 / agent 名称
  var sourceHtml = '';
  if (evt.source === 'software') {
    var catLabel = evt.softwareCategoryLabel || evt.softwareCategory || '软件';
    sourceHtml = '<span class="source-badge source-software">⚙ ' + escapeHtml(catLabel) + '</span>';
    if (evt.agentName) {
      var agentDisplay = evt.agentName.charAt(0).toUpperCase() + evt.agentName.slice(1);
      sourceHtml += '<span class="source-badge source-agent">👤 ' + escapeHtml(agentDisplay) + '</span>';
    }
  } else {
    sourceHtml = '<span class="source-badge source-assistant">👤 用户</span>';
  }
  
  const ftBadge = evt.fileType ? '<span class="file-type-badge">' + escapeHtml(evt.fileType) + '</span>' : '';
  const timeHtml = '<span class="event-time">' + timeAgo(evt.timestamp) + '</span>';
  li.innerHTML = dot + '<div class="event-body"><div class="event-path-row"><span class="event-path-text" title="' + escapeHtml(fullPath || displayPath) + '">' + escapeHtml(displayPath) + '</span>' + copyBtn + '</div><div class="event-meta">' + typeBadge + sourceHtml + ftBadge + timeHtml + '</div></div>';
  return li;
}

function appendEvents(eventList) {
  const list = document.getElementById('eventList');
  const empty = document.getElementById('emptyState');
  if (empty) empty.remove();
  for (const evt of eventList) {
    if (evt.id > lastEventId) lastEventId = evt.id;
    var el = renderEvent(evt);
    if (!matchesFilter(evt)) el.style.display = 'none';
    if (list.firstChild) {
      list.insertBefore(el, list.firstChild);
    } else {
      list.appendChild(el);
    }
    trackNewSource(evt);
  }
  eventCount += eventList.length;
}

function matchesFilter(evt) {
  var types = activeFilters.types;
  var sources = activeFilters.sources;
  var categories = activeFilters.categories;
  var agents = activeFilters.agents;
  // 全部未激活 = 显示所有
  if (types.size === 0 && sources.size === 0 && categories.size === 0 && agents.size === 0) return true;
  // 各维度 AND：如果该维度有激活项，必须匹配至少一个
  if (types.size > 0 && !types.has(evt.eventType)) return false;
  if (sources.size > 0 && !sources.has(evt.source)) return false;
  if (categories.size > 0 && !categories.has(evt.softwareCategory)) return false;
  if (agents.size > 0 && !agents.has(evt.agentName)) return false;
  return true;
}

function toggleFilter(filterValue, filterGroup) {
  var set;
  if (filterGroup === 'type') set = activeFilters.types;
  else if (filterGroup === 'source') set = activeFilters.sources;
  else if (filterGroup === 'category') set = activeFilters.categories;
  else if (filterGroup === 'agent') set = activeFilters.agents;
  else return;

  if (set.has(filterValue)) {
    set.delete(filterValue);
  } else {
    set.add(filterValue);
  }
  applyFilterToDOM();
  updateFilterButtons();
  updateClearButton();
}

function resetAllFilters() {
  activeFilters.types.clear();
  activeFilters.sources.clear();
  activeFilters.categories.clear();
  activeFilters.agents.clear();
  applyFilterToDOM();
  updateFilterButtons();
  updateClearButton();
}

function applyFilterToDOM() {
  var items = document.querySelectorAll('.event-item');
  items.forEach(function(el) {
    // 从 dataset 重建事件对象用于匹配
    var evt = {
      eventType: el.dataset.type,
      source: el.dataset.source,
      softwareCategory: el.dataset.category || null,
      agentName: el.dataset.agent || null
    };
    el.style.display = matchesFilter(evt) ? '' : 'none';
  });
}

function updateFilterButtons() {
  var allActive = activeFilters.types.size === 0 && activeFilters.sources.size === 0
    && activeFilters.categories.size === 0 && activeFilters.agents.size === 0;
  document.querySelectorAll('.filter-btn').forEach(function(b) {
    var fv = b.dataset.filter;
    var fg = b.dataset.group;
    if (fv === 'all') {
      b.classList.toggle('active', allActive);
    } else if (fg === 'type') {
      b.classList.toggle('active', activeFilters.types.has(fv));
    } else if (fg === 'source') {
      b.classList.toggle('active', activeFilters.sources.has(fv));
    } else if (fg === 'category') {
      b.classList.toggle('active', activeFilters.categories.has(fv));
    } else if (fg === 'agent') {
      b.classList.toggle('active', activeFilters.agents.has(fv));
    }
  });
}

function updateStats(stats) {
  document.getElementById('totalBadge').textContent = (stats && stats.total != null ? stats.total : eventCount) + ' \\u6761';
  document.getElementById('recentBadge').textContent = '\\u6700\\u8fd15min: ' + (stats && stats.recent5min != null ? stats.recent5min : 0);
  if (stats && stats.byType) {
    document.getElementById('changeBadge').textContent = '\\u4fee\\u6539 ' + (stats.byType.change || 0);
    document.getElementById('addBadge').textContent = '\\u65b0\\u589e ' + ((stats.byType.add || 0) + (stats.byType.addDir || 0));
    document.getElementById('deleteBadge').textContent = '\\u5220\\u9664 ' + ((stats.byType.unlink || 0) + (stats.byType.unlinkDir || 0));
    document.getElementById('renameBadge').textContent = '\\u91cd\\u547d\\u540d ' + (stats.byType.rename || 0);
  }
}

/** 显示确认弹窗，返回 Promise<boolean> */
function showConfirmModal(msg) {
  return new Promise(function(resolve) {
    var overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    
    var card = document.createElement('div');
    card.className = 'confirm-card';
    
    var icon = document.createElement('div');
    icon.className = 'confirm-icon';
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 9v4"/><path d="M12 17v.01"/><circle cx="12" cy="12" r="10"/></svg>';
    
    var text = document.createElement('div');
    text.className = 'confirm-text';
    text.textContent = msg;
    
    var actions = document.createElement('div');
    actions.className = 'confirm-actions';
    
    var cancelBtn = document.createElement('button');
    cancelBtn.className = 'confirm-btn confirm-cancel';
    cancelBtn.textContent = '取消';
    cancelBtn.onclick = function() {
      close();
      resolve(false);
    };
    
    var okBtn = document.createElement('button');
    okBtn.className = 'confirm-btn confirm-ok';
    okBtn.textContent = '确定';
    okBtn.onclick = function() {
      close();
      resolve(true);
    };
    
    function close() {
      overlay.classList.remove('active');
      card.classList.remove('active');
      setTimeout(function() {
        if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      }, 200);
    }
    
    actions.appendChild(cancelBtn);
    actions.appendChild(okBtn);
    card.appendChild(icon);
    card.appendChild(text);
    card.appendChild(actions);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    
    // 触发入场动画
    requestAnimationFrame(function() {
      overlay.classList.add('active');
      card.classList.add('active');
    });
    
    // 点击遮罩层取消
    overlay.addEventListener('click', function(e) {
      if (e.target === overlay) {
        close();
        resolve(false);
      }
    });
    
    // ESC 键取消
    function onKeyDown(e) {
      if (e.key === 'Escape') {
        close();
        resolve(false);
        document.removeEventListener('keydown', onKeyDown);
      }
    }
    document.addEventListener('keydown', onKeyDown);
  });
}

function clearEvents() {
  var hasFilter = activeFilters.types.size > 0 || activeFilters.sources.size > 0
    || activeFilters.categories.size > 0 || activeFilters.agents.size > 0;
  var confirmMsg = hasFilter ? '确定清空当前筛选的 ' + countVisible() + ' 条事件？' : '确定清空全部 ' + eventCount + ' 条事件？';
  
  showConfirmModal(confirmMsg).then(function(confirmed) {
    if (!confirmed) return;
    
    var body = null;
    if (hasFilter) {
      body = JSON.stringify({
        types: Array.from(activeFilters.types),
        sources: Array.from(activeFilters.sources),
        categories: Array.from(activeFilters.categories),
        agents: Array.from(activeFilters.agents)
      });
    }
    authFetch(BASE + '/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
      .then(function(r) { return r.json(); })
      .then(function(data) {
        showToast('已清空 ' + (data.cleared || 0) + ' 条事件');
        // 重新拉取剩余事件
        return authFetch(BASE + '/history?limit=200');
      })
      .then(function(r) { return r.json(); })
      .then(function(allEvents) {
        var list = document.getElementById('eventList');
        list.innerHTML = '';
        eventCount = 0;
        lastEventId = 0;
        if (Array.isArray(allEvents) && allEvents.length > 0) {
          for (var i = allEvents.length - 1; i >= 0; i--) {
            if (allEvents[i].id > lastEventId) lastEventId = allEvents[i].id;
          }
          appendEvents(allEvents);
        } else {
          list.innerHTML = '<li class="empty-state" id="emptyState"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 20V10"/><path d="M18 20V4"/><path d="M6 20v-4"/></svg><p>\u5df2\u6e05\u7a7a</p></li>';
        }
        fetchStats();
      })
      .catch(function() {
        showToast('清空失败，请稍后重试');
      });
  });
}

/** 统计当前筛选条件下可见的事件数 */
function countVisible() {
  var items = document.querySelectorAll('.event-item');
  var count = 0;
  for (var i = 0; i < items.length; i++) {
    if (items[i].style.display !== 'none') count++;
  }
  return count;
}

/** 根据是否有激活的过滤器更新清空按钮文字 */
function updateClearButton() {
  var btn = document.getElementById('clearBtn');
  if (!btn) return;
  var hasFilter = activeFilters.types.size > 0 || activeFilters.sources.size > 0
    || activeFilters.categories.size > 0 || activeFilters.agents.size > 0;
  if (hasFilter) {
    btn.textContent = '\uD83D\uDDD1 \u6E05\u7A7A\u9009\u4E2D'; // 🗑 清空选中
    btn.style.borderColor = '#ef4444';
    btn.style.color = '#ef4444';
  } else {
    btn.textContent = '\uD83D\uDDD1 \u6E05\u7A7A\u5168\u90E8'; // 🗑 清空全部
    btn.style.borderColor = '';
    btn.style.color = '';
  }
}

// 页面加载时若 URL 带 clear=1，说明刚执行过清空跳转，清理 URL
if (location.search.indexOf('clear=1') !== -1) {
  history.replaceState(null, '', location.pathname);
}

function showToast(msg) {
  var t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(function() { t.classList.remove('show'); }, 2000);
}

let _sseConn = null;
let _sseActive = false;

// 定时轮询（当 SSE 不可用时的主要实时更新方式）
function startPolling() {
  if (_pollTimer) return;
  pollLoop();
  _pollTimer = setInterval(pollLoop, 2000);
}
function stopPolling() {
  if (_pollTimer) { clearInterval(_pollTimer); _pollTimer = null; }
}
function pollLoop() {
  authFetch(BASE + '/history?limit=20&since=' + lastEventId)
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (Array.isArray(data) && data.length > 0) {
        appendEvents(data);
      }
    })
    .catch(function() {});
  fetchStats();
}

// SSE 连接（尝试），失败时自动降级到轮询
function connectSSE() {
  if (typeof EventSource === 'undefined') {
    startPolling();
    return;
  }
  try {
    var url = BASE + '/events';
    if (HANA_TOKEN) {
      url += (url.indexOf('?') === -1 ? '?' : '&') + 'token=' + encodeURIComponent(HANA_TOKEN);
    }
    _sseConn = new EventSource(url);
    _sseConn.addEventListener('connected', function() {
      _sseActive = true;
      stopPolling();
    });
    _sseConn.addEventListener('events', function(e) {
      try {
        var data = JSON.parse(e.data);
        if (data.payload && Array.isArray(data.payload) && data.payload.length > 0) {
          appendEvents(data.payload);
        }
      } catch(_) {}
    });
    _sseConn.addEventListener('stats', function(e) {
      try {
        var data = JSON.parse(e.data);
        if (data.payload) updateStats(data.payload);
      } catch(_) {}
    });
    _sseConn.addEventListener('clear', function(e) {
      // 远端清空事件：重新拉取历史以确保 UI 准确（处理过滤清空场景）
      authFetch(BASE + '/history?limit=200')
        .then(function(r) { return r.json(); })
        .then(function(allEvents) {
          var list = document.getElementById('eventList');
          list.innerHTML = '';
          eventCount = 0;
          lastEventId = 0;
          if (Array.isArray(allEvents) && allEvents.length > 0) {
            for (var i = allEvents.length - 1; i >= 0; i--) {
              if (allEvents[i].id > lastEventId) lastEventId = allEvents[i].id;
            }
            appendEvents(allEvents);
          } else {
            list.innerHTML = '<li class="empty-state" id="emptyState"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M12 20V10"/><path d="M18 20V4"/><path d="M6 20v-4"/></svg><p>\u5df2\u6e05\u7a7a</p></li>';
          }
          fetchStats();
        })
        .catch(function() {});
    });
    _sseConn.onerror = function() {
      _sseActive = false;
      if (_sseConn) { _sseConn.close(); _sseConn = null; }
      startPolling();
    };
    window.addEventListener('beforeunload', function() {
      stopPolling();
      if (_sseConn) { _sseConn.close(); _sseConn = null; }
    });
  } catch(_) {
    startPolling();
  }
}

function buildSourceFilters() {
  var container = document.getElementById('sourceFilters');
  if (!container) return;
  container.innerHTML = '';

  function addBtn(text, filterValue, filterGroup) {
    var btn = document.createElement('button');
    btn.className = 'filter-btn';
    btn.textContent = text;
    btn.dataset.filter = filterValue;
    btn.dataset.group = filterGroup;
    btn.onclick = function() {
      if (filterValue === 'all') {
        resetAllFilters();
      } else {
        toggleFilter(filterValue, filterGroup);
      }
    };
    container.appendChild(btn);
  }

  addBtn('👤 用户', 'assistant', 'source');

  var agents = window.__fmInitAgents || [];
  for (var i = 0; i < agents.length; i++) {
    var name = agents[i];
    var displayName = name.charAt(0).toUpperCase() + name.slice(1);
    addBtn('👤 ' + displayName, name, 'agent');
  }

  var sep = document.createElement('span');
  sep.style.cssText = 'color:var(--border);margin:0 4px;';
  sep.textContent = '|';
  container.appendChild(sep);

  var catOrder = ['session', 'activity', 'desk', 'checkpoint', 'temp', 'log', 'other'];
  var catLabels = { session: '会话', activity: '活动', desk: '书桌', checkpoint: '检查点', temp: '临时', log: '日志', other: '系统' };
  for (var j = 0; j < catOrder.length; j++) {
    var cat = catOrder[j];
    var catLabel = catLabels[cat] || cat;
    addBtn('⚙ ' + catLabel, cat, 'category');
  }
}

var _knownAgents = {};
var _knownCategories = {};
function trackNewSource(evt) {
  var changed = false;
  if (evt.agentName && !_knownAgents[evt.agentName]) {
    _knownAgents[evt.agentName] = true;
    changed = true;
  }
  if (evt.softwareCategory && !_knownCategories[evt.softwareCategory]) {
    _knownCategories[evt.softwareCategory] = true;
    changed = true;
  }
  if (changed) {
    window.__fmInitAgents = Object.keys(_knownAgents);
    window.__fmInitCategories = Object.keys(_knownCategories);
    buildSourceFilters();
  }
}

function fetchStats() {
  authFetch(BASE + '/stats')
    .then(function(r) { return r.json(); })
    .then(function(s) { updateStats(s); })
    .catch(function() {});
}

function manualRefresh() {
  showToast('🔄 刷新中...');
  authFetch(BASE + '/history?limit=50&since=' + lastEventId)
    .then(function(r) { return r.json(); })
    .then(function(data) {
      if (Array.isArray(data) && data.length > 0) {
        appendEvents(data);
      }
      return authFetch(BASE + '/stats');
    })
    .then(function(r) { return r.json(); })
    .then(function(stats) {
      updateStats(stats);
      showToast('已刷新');
    })
    .catch(function() {
      showToast('刷新失败，请稍后重试');
    });
}

if (window.parent) {
  window.parent.postMessage({ type: 'ready' }, '*');
}

// 服务端注入的初始事件（已在 HTML 渲染时注入，绕过鉴权）
try {
  if (window.__fmInitEvents && Array.isArray(window.__fmInitEvents) && window.__fmInitEvents.length > 0) {
    // 先初始化已知来源追踪
    for (var _i = 0; _i < window.__fmInitEvents.length; _i++) {
    var _evt = window.__fmInitEvents[_i];
    if (_evt.agentName) _knownAgents[_evt.agentName] = true;
    if (_evt.softwareCategory) _knownCategories[_evt.softwareCategory] = true;
  }
  appendEvents(window.__fmInitEvents);
}
if (window.__fmInitStats) { updateStats(window.__fmInitStats); }
// 构建动态过滤按钮
buildSourceFilters();
updateClearButton();

// 事件委托：处理复制按钮点击
(function() {
  var list = document.getElementById('eventList');
  if (list) {
    list.addEventListener('click', function(e) {
      var btn = e.target.closest('.copy-btn');
      if (btn) handleCopyClick(e);
    });
  }
})();

// 启动实时推送：优先尝试 SSE，失败自动降级到轮询
setTimeout(function() { connectSSE(); }, 500);
// 兜底：3s 后若 SSE 未连上且轮询未启动，自动开启轮询
setTimeout(function() {
  if (!_sseActive && !_pollTimer) startPolling();
}, 3000);
} catch(e) {
  // 初始化失败，尝试显示错误状态
  var list = document.getElementById('eventList');
  if (list) list.innerHTML = '<li class="empty-state"><p>⚠ 初始化失败</p><p style="font-size:11px">' + e.message + '</p></li>';
}
`;

function renderPage(c, ctx, surface, mode) {
  const hanaCss = c.req.query("hana-css") || "";
  const theme = c.req.query("hana-theme") || "inherit";
  const base = `/api/plugins/${ctx.pluginId}`;
  const isWidget = surface === "widget";
  const isEmpty = mode === "empty";

  // 提取 token 用于鉴权传递
  const token = extractToken(c);
  const tokenJson = token ? JSON.stringify(token) : "null";

  // 处理清空请求：服务端清空缓冲区
  if (c.req.query("clear") === "1") {
    ctx._fileMonitorApi?.clearEvents?.();
  }

  // 服务端注入当前事件，绕过客户端首次 fetch 的鉴权等待
  // 当 mode="empty" 时，即使不经鉴权也渲染完整界面（无初始事件数据）
  const api = ctx._fileMonitorApi;
  const agentName = api?.agentName || "助手";
  let initEventsJson = "[]";
  let initStatsJson = '{"total":0,"recent5min":0,"byType":{}}';
  let initAgentsJson = "[]";
  let initCategoriesJson = "[]";
  if (!isEmpty) {
    try {
      const initEvents = api?.getEvents ? api.getEvents(50, 0) : [];
      initEventsJson = JSON.stringify(initEvents);
      const initStats = api?.getStats ? api.getStats() : { total: 0, recent5min: 0, byType: {} };
      initStatsJson = JSON.stringify(initStats);
      // 收集活跃的 agent 名称和软件子类别
      const agentSet = new Set();
      const categorySet = new Set();
      for (const evt of initEvents) {
        if (evt.agentName) agentSet.add(evt.agentName);
        if (evt.softwareCategory) categorySet.add(evt.softwareCategory);
      }
      initAgentsJson = JSON.stringify([...agentSet]);
      initCategoriesJson = JSON.stringify([...categorySet]);
    } catch {}
  }

  // 替换占位符
  const clientJs = CLIENT_JS
    .replace("API_BASE_PLACEHOLDER", base)
    .replace("WIDGET_PLACEHOLDER", isWidget ? "true" : "false");

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${isWidget ? (typeof ctx === "object" ? "文件监控" : "File Monitor") : "File Monitor - 文件变更监控"}</title>
  ${hanaCss && /^(?:\/|https?:\/\/)[-\w./?=&%+#@!*()~:]+$/.test(hanaCss) ? `<link rel="stylesheet" href="${hanaCss}">` : ""}
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    :root {
      --bg: ${isWidget ? "transparent" : "var(--hana-bg, #f8f9fa)"};
      --bg-card: var(--hana-bg-card, #ffffff);
      --text: var(--hana-text, #1a1a2e);
      --text-secondary: var(--hana-text-secondary, #6b7280);
      --border: var(--hana-border, #e5e7eb);
      --accent: var(--hana-accent, #6366f1);
      --radius: 8px;
      --font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans SC", sans-serif;
      --mono-font: "SF Mono", "Fira Code", "Consolas", monospace;
    }
    body {
      font-family: var(--font);
      background: var(--bg);
      color: var(--text);
      padding: ${isWidget ? "0" : "16px"};
      font-size: ${isWidget ? "12px" : "14px"};
      line-height: 1.5;
      overflow-x: hidden;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
      gap: 8px;
      ${isWidget ? "display: none;" : ""}
    }
    .header h1 {
      font-size: 18px;
      font-weight: 600;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .header h1 svg { width: 22px; height: 22px; stroke: var(--accent); }
    .stats { display: flex; gap: 12px; font-size: 12px; color: var(--text-secondary); flex-wrap: wrap; }
    .stat-badge {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 2px 8px;
      white-space: nowrap;
    }
    .filters { display: flex; gap: 6px; margin-bottom: 10px; flex-wrap: wrap; ${isWidget ? "margin-top: 8px;" : ""} }
    .filter-btn {
      padding: 2px 10px;
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--bg-card);
      color: var(--text-secondary);
      cursor: pointer;
      font-size: 11px;
      font-family: var(--font);
      transition: all 0.15s;
    }
    .filter-btn:hover { border-color: var(--accent); color: var(--accent); }
    .filter-btn.active { background: var(--accent); color: #fff; border-color: var(--accent); }
    .actions-row { display: flex; gap: 8px; margin-bottom: 8px; }
    .action-btn {
      padding: 3px 12px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      background: var(--bg-card);
      cursor: pointer;
      font-size: 12px;
      font-family: var(--font);
      transition: all 0.15s;
    }
    .action-refresh { color: var(--accent); border-color: var(--accent); }
    .action-refresh:hover { background: var(--accent); color: #fff; }
    .action-clear { color: var(--text-secondary); }
    .action-clear:hover { border-color: #ef4444; color: #ef4444; }
    .event-list { list-style: none; }
    .event-item {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: ${isWidget ? "4px 0" : "6px 8px"};
      border-bottom: 1px solid var(--border);
      animation: fadeIn 0.2s ease;
      font-size: ${isWidget ? "11px" : "13px"};
    }
    .event-item:last-child { border-bottom: none; }
    @keyframes fadeIn { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
    .event-dot { flex-shrink: 0; width: 8px; height: 8px; border-radius: 50%; margin-top: 5px; }
    .event-body { flex: 1; min-width: 0; }
    .event-meta { display: flex; gap: 6px; align-items: center; margin-top: 2px; font-size: ${isWidget ? "10px" : "11px"}; color: var(--text-secondary); }
    .event-type-badge { display: inline-block; padding: 0 5px; border-radius: 3px; font-size: 10px; font-weight: 600; font-family: var(--mono-font); }
    .file-type-badge { display: inline-block; padding: 0 4px; border-radius: 3px; background: var(--bg); border: 1px solid var(--border); font-size: 9px; font-family: var(--mono-font); color: var(--text-secondary); }
    .source-badge { display: inline-block; padding: 0 5px; border-radius: 3px; font-size: 10px; font-family: var(--mono-font); }
    .source-assistant { background: #f0fff0; color: #22c55e; border: 1px solid #d4f7d4; }
    .source-software { background: #f0f0ff; color: #6366f1; border: 1px solid #d4d4f7; }
    .source-agent { background: #fff8f0; color: #f59e0b; border: 1px solid #f7e4c4; }
    .event-time { white-space: nowrap; }
    .empty-state { text-align: center; padding: ${isWidget ? "20px 8px" : "40px 16px"}; color: var(--text-secondary); }
    .empty-state svg { width: ${isWidget ? "28px" : "40px"}; height: ${isWidget ? "28px" : "40px"}; stroke: var(--border); margin-bottom: 8px; }
    .empty-state p { font-size: ${isWidget ? "11px" : "13px"}; }
    .toast {
      position: fixed;
      bottom: 16px;
      left: 50%;
      transform: translateX(-50%);
      background: #1a1a2e;
      color: #fff;
      padding: 6px 14px;
      border-radius: var(--radius);
      font-size: 12px;
      opacity: 0;
      transition: opacity 0.3s;
      pointer-events: none;
      z-index: 999;
    }
    .toast.show { opacity: 1; }
    .confirm-overlay {
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.35);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 9999;
      opacity: 0;
      transition: opacity 0.2s ease;
    }
    .confirm-overlay.active { opacity: 1; }
    .confirm-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 24px 28px 20px;
      width: 320px;
      max-width: 90vw;
      box-shadow: 0 8px 32px rgba(0,0,0,0.15);
      transform: scale(0.92) translateY(8px);
      transition: transform 0.2s ease, opacity 0.2s ease;
      opacity: 0;
    }
    .confirm-card.active {
      transform: scale(1) translateY(0);
      opacity: 1;
    }
    .confirm-icon {
      text-align: center;
      margin-bottom: 12px;
    }
    .confirm-icon svg {
      width: 32px;
      height: 32px;
      stroke: #f59e0b;
    }
    .confirm-text {
      text-align: center;
      font-size: 14px;
      line-height: 1.6;
      color: var(--text);
      margin-bottom: 20px;
      word-break: break-word;
    }
    .confirm-actions {
      display: flex;
      gap: 10px;
      justify-content: center;
    }
    .confirm-btn {
      padding: 7px 24px;
      border: 1px solid var(--border);
      border-radius: var(--radius);
      font-size: 13px;
      font-family: var(--font);
      cursor: pointer;
      transition: all 0.15s;
      min-width: 80px;
    }
    .confirm-cancel {
      background: var(--bg-card);
      color: var(--text-secondary);
    }
    .confirm-cancel:hover {
      border-color: var(--text-secondary);
      color: var(--text);
    }
    .confirm-ok {
      background: #ef4444;
      color: #fff;
      border-color: #ef4444;
    }
    .confirm-ok:hover {
      background: #dc2626;
      border-color: #dc2626;
    }
    .event-path-row { display: flex; align-items: flex-start; gap: 4px; }
    .event-path-text {
      flex: 1;
      min-width: 0;
      font-family: var(--mono-font);
      font-size: ${isWidget ? "11px" : "12px"};
      word-break: break-all;
      white-space: pre-wrap;
      cursor: default;
    }
    .event-path-text:hover { color: var(--text); }
    .copy-btn {
      flex-shrink: 0;
      width: 20px;
      height: 20px;
      padding: 0;
      border: none;
      background: none;
      cursor: pointer;
      opacity: 0.45;
      transition: opacity 0.15s;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: 1px;
      color: var(--text-secondary);
    }
    .copy-btn:hover { opacity: 1; color: var(--accent); }
    .copy-btn.copied { opacity: 1; color: #22c55e; }
    .copy-btn svg { width: 14px; height: 14px; stroke: currentColor; fill: none; stroke-width: 2; }
  </style>
</head>
<body data-hana-theme="${theme.replace(/"/g, "&quot;")}" data-surface="${surface}">
  <div class="header">
    <h1>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
        <polyline points="14 2 14 8 20 8"/>
        <line x1="16" y1="13" x2="8" y2="13"/>
        <line x1="16" y1="17" x2="8" y2="17"/>
      </svg>
      File Monitor
    </h1>
    <div style="display:flex;gap:6px;align-items:center;">
      <span class="stat-badge" id="totalBadge">0 条</span>
    </div>
  </div>
  <div class="stats" id="statsRow">
    <span class="stat-badge" id="recentBadge">最近 5min: 0</span>
    <span class="stat-badge" id="changeBadge">修改 0</span>
    <span class="stat-badge" id="addBadge">新增 0</span>
    <span class="stat-badge" id="deleteBadge">删除 0</span>
    <span class="stat-badge" id="renameBadge">重命名 0</span>
  </div>
  <div class="filters" id="filterRow">
    <button class="filter-btn" data-filter="all" data-group="all" onclick="resetAllFilters()">全部</button>
    <button class="filter-btn" data-filter="change" data-group="type" onclick="toggleFilter('change','type')">修改</button>
    <button class="filter-btn" data-filter="add" data-group="type" onclick="toggleFilter('add','type')">新增</button>
    <button class="filter-btn" data-filter="unlink" data-group="type" onclick="toggleFilter('unlink','type')">删除</button>
    <button class="filter-btn" data-filter="rename" data-group="type" onclick="toggleFilter('rename','type')">重命名</button>
    <span style="color:var(--border);margin:0 4px;">|</span>
    <span id="sourceFilters"></span>
  </div>
  <div class="actions-row" id="actionsRow">
    <button class="action-btn action-refresh" onclick="manualRefresh()">🔄 刷新</button>
    <button class="action-btn action-clear" id="clearBtn" onclick="clearEvents()">🗑 清空全部</button>
  </div>
  <ul class="event-list" id="eventList">
    <li class="empty-state" id="emptyState">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M12 20V10"/><path d="M18 20V4"/><path d="M6 20v-4"/>
      </svg>
      <p>暂无文件变更事件</p>
      <p style="font-size:11px;margin-top:4px;">Hanako 修改文件后，点击「🔄 刷新」查看最新事件</p>
    </li>
  </ul>
  <div class="toast" id="toast"></div>
  <script>window.__HANA_TOKEN__ = ${tokenJson};</script>
  <script>window.__fmInitEvents = ${initEventsJson}; window.__fmInitStats = ${initStatsJson}; window.__fmInitAgents = ${initAgentsJson}; window.__fmInitCategories = ${initCategoriesJson};</script>
  <script>if(window.parent){window.parent.postMessage({type:'ready'},'*')}</script>
  <script>${clientJs}</script>
</body>
</html>`;
}

/** 简易加载中 HTML（含自动轮询刷新） */
function renderLoading(c, ctx, surface) {
  const isWidget = surface === "widget";
  const base = `/api/plugins/${ctx.pluginId}`;
  // 获取 token 以绕过鉴权（优先 header，fallback query）
  const authHeader = c.req.header("Authorization") || "";
  let token = "";
  if (authHeader.startsWith("Bearer ")) token = authHeader.slice(7);
  if (!token) token = c.req.query("token") || "";
  const authHeaderObj = token ? `{headers:{'Authorization':'Bearer ${token.replace(/'/g, "\\'")}'}}` : "{}";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font-family:-apple-system,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;color:#999;font-size:${isWidget?"12px":"14px"};background:transparent;gap:8px}@keyframes dots{0%,20%{content:''}40%{content:'.'}60%{content:'..'}80%,100%{content:'...'}}#dots::after{content:'';animation:dots 2s infinite}</style></head><body><p>⏳ 文件监控正在初始化<span id="dots"></span></p><p style="font-size:11px;color:#bbb">初始化完成后将自动刷新</p><script>window.parent?.postMessage({type:'ready'},'*');let n=0;function poll(){fetch('${base}/history',${authHeaderObj}).then(r=>r.ok&&r.json().then(d=>{if(Array.isArray(d)&&d.length>0||++n>3&&r.ok)location.reload()})).catch(()=>{}).finally(()=>{if(n<10)setTimeout(poll,3000)})}setTimeout(poll,3000);<\/script></body></html>`;
}

/** 获取 API（可能还未就绪） */
function getApi(ctx) {
  const api = ctx._fileMonitorApi;
  if (!api || typeof api.getEvents !== "function") return null;
  return api;
}

// ── Route 注册（所有 handler 在请求时检查 API 可用性）──

export default function registerFileMonitorRoutes(app, ctx) {
  // SSE 连接计数器，防止无限制并发耗尽资源
  let sseConnections = 0;
  const MAX_SSE_CONNECTIONS = 10;

  // 页面 — 请求时才检查 API 是否就绪
  // 注意：不因鉴权失败返回 401，因为桌面端 iframe 可能无法获取 token。
  // 无鉴权时仅渲染空数据页面，客户端 JS 后续通过带 token 的 authFetch 拉取数据。
  app.get("/page", (c) => {
    const api = getApi(ctx);
    if (!api) return c.html(renderLoading(c, ctx, "page"));
    // 尝试鉴权但不阻塞渲染：失败时仍渲染页面（仅无初始数据）
    const authorized = verifyOrSetAuth(ctx, c);
    return c.html(renderPage(c, ctx, "page", authorized ? undefined : "empty"));
  });

  app.get("/widget", (c) => {
    const api = getApi(ctx);
    if (!api) return c.html(renderLoading(c, ctx, "widget"));
    const authorized = verifyOrSetAuth(ctx, c);
    return c.html(renderPage(c, ctx, "widget", authorized ? undefined : "empty"));
  });

  // API: 获取历史事件
  app.get("/history", (c) => {
    const api = getApi(ctx);
    if (!api) return c.json([]);
    if (!verifyOrSetAuth(ctx, c)) return c.json({ error: "unauthorized" }, 401);
    const limit = parseInt(c.req.query("limit")) || 50;
    const since = parseInt(c.req.query("since")) || 0;
    return c.json(api.getEvents(limit, since));
  });

  // API: 获取统计
  app.get("/stats", (c) => {
    const api = getApi(ctx);
    if (!api) return c.json({ total: 0, recent5min: 0, byType: {} });
    if (!verifyOrSetAuth(ctx, c)) return c.json({ error: "unauthorized" }, 401);
    return c.json(api.getStats());
  });

  // API: 清空事件（支持过滤条件：按当前筛选仅清空匹配的事件）
  app.post("/clear", async (c) => {
    const api = getApi(ctx);
    if (!verifyOrSetAuth(ctx, c)) return c.json({ error: "unauthorized" }, 401);
    let filters = null;
    try {
      const body = await c.req.json();
      if (body && (body.types || body.sources || body.categories || body.agents)) {
        filters = {
          types: Array.isArray(body.types) ? body.types : null,
          sources: Array.isArray(body.sources) ? body.sources : null,
          categories: Array.isArray(body.categories) ? body.categories : null,
          agents: Array.isArray(body.agents) ? body.agents : null,
        };
      }
    } catch { /* body 为空或解析失败 → 清空全部 */ }
    const evtCount = api?.clearFilteredEvents
      ? api.clearFilteredEvents(filters)
      : (api?.clearEvents ? api.clearEvents() : 0);
    if (ctx.bus.emit) {
      ctx.bus.emit({ type: "file-monitor:clear", payload: filters ? { filtered: true } : { all: true } });
    }
    return c.json({ ok: true, cleared: evtCount, filtered: !!filters });
  });

  // SSE: 实时事件推送 — 优先 EventBus 订阅，无 EventBus 时降级为轮询
  app.get("/events", (c) => {
    const api = getApi(ctx);
    if (!api) return c.json({ error: "API not ready" }, 503);
    if (!verifyOrSetAuth(ctx, c)) return c.json({ error: "unauthorized" }, 401);

    if (sseConnections >= MAX_SSE_CONNECTIONS) {
      return c.json({ error: "too many SSE connections" }, 503);
    }
    sseConnections++;

    const te = new TextEncoder();
    let lastSentId = 0;
    let statsTimer;
    let fallbackPollTimer;
    let unsub = () => {};
    const abortSignal = c.req.raw?.signal;

    const stream = new ReadableStream({
      async start(controller) {
        // 等待 API 就绪（最多 15 秒）
        let api = getApi(ctx);
        if (!api) {
          controller.enqueue(te.encode("data: " + JSON.stringify({ type: "loading" }) + "\n\n"));
          for (let i = 0; i < 15 && !api; i++) {
            if (abortSignal?.aborted) return;
            await new Promise(r => setTimeout(r, 1000));
            api = getApi(ctx);
          }
          if (!api) {
            controller.enqueue(te.encode("data: " + JSON.stringify({ type: "error", payload: "API not ready" }) + "\n\n"));
            controller.close();
            return;
          }
        }

        // initial connection
        controller.enqueue(te.encode("data: " + JSON.stringify({ type: "connected" }) + "\n\n"));

        // stats every 10s（stats 变化频率低，无需 5s 一次）
        statsTimer = setInterval(() => {
          try {
            const stats = api.getStats();
            controller.enqueue(te.encode("data: " + JSON.stringify({ type: "stats", payload: stats }) + "\n\n"));
          } catch (_) {}
        }, 10000);

        const hasEventBus = !!(ctx.bus && ctx.bus.subscribe);

        if (hasEventBus) {
          // 主通道：EventBus 订阅，实时推送
          unsub = ctx.bus.subscribe(
            (event) => {
              if (event.type === "file-monitor:change" && event.payload) {
                if (event.payload.id > lastSentId) {
                  lastSentId = event.payload.id;
                  try { controller.enqueue(te.encode("data: " + JSON.stringify({ type: "events", payload: [event.payload] }) + "\n\n")); } catch {}
                }
              } else if (event.type === "file-monitor:clear") {
                lastSentId = 0;
                try { controller.enqueue(te.encode("data: " + JSON.stringify({ type: "clear" }) + "\n\n")); } catch {}
              }
            },
            { types: ["file-monitor:change", "file-monitor:clear"] }
          );
          // EventBus 活跃时不启动轮询，减少无谓开销
        } else {
          // 降级：无 EventBus 时用轮询（每 3 秒）
          fallbackPollTimer = setInterval(() => {
            try {
              const latest = api.getEvents(20, lastSentId);
              if (latest.length > 0) {
                for (const evt of latest) {
                  if (evt.id > lastSentId) lastSentId = evt.id;
                }
                controller.enqueue(te.encode("data: " + JSON.stringify({ type: "events", payload: latest }) + "\n\n"));
              }
            } catch {}
          }, 3000);
        }

        // 等待客户端断开（通过 AbortSignal 或超时 1 小时）
        await new Promise((resolve) => {
          if (abortSignal) {
            abortSignal.addEventListener("abort", resolve, { once: true });
          }
          setTimeout(resolve, 3600000);
        });
      },
      cancel() {
        clearInterval(statsTimer);
        clearInterval(fallbackPollTimer);
        unsub();
        sseConnections = Math.max(0, sseConnections - 1);
      }
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      }
    });
  });

  ctx.log.info("File Monitor routes registered");
}
