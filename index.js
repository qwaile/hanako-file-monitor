/**
 * file-monitor/index.js
 *
 * File Monitor 插件主生命周期。
 * 启动文件系统监听，收集所有文件变更事件并通过 EventBus 和内存缓存对外提供。
 */

import fs from "fs";
import path from "path";

// ── 工具函数 ──

const IGNORE_DIRS = new Set([
  ".git", "node_modules", "dist", "build", ".next",
  ".turbo", "coverage", "__pycache__", ".venv", ".cache",
  ".reasonix",
  // 注意：.hanako 不在默认忽略列表中。用户若想排除 Hanako 内部文件，
  // 可在插件配置 ignoredPatterns 中添加 ".hanako"
]);

/** 检查路径是否应被忽略 */
function shouldIgnore(filePath, customIgnores = []) {
  const parts = filePath.replace(/\\/g, "/").split("/");
  for (const part of parts) {
    if (IGNORE_DIRS.has(part)) return true;
  }
  if (customIgnores.length > 0) {
    for (const pattern of customIgnores) {
      if (pattern.startsWith("*.") && filePath.endsWith(pattern.slice(1))) return true;
      // 按路径段匹配（与 IGNORE_DIRS 一致），避免子串误匹配
      if (parts.includes(pattern)) return true;
    }
  }
  return false;
}

/** 生成简短文件类型标签 */
function getFileTypeLabel(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".js": "JS", ".ts": "TS", ".tsx": "TSX", ".jsx": "JSX",
    ".json": "JSON", ".md": "MD", ".mdx": "MDX",
    ".css": "CSS", ".scss": "SCSS", ".less": "LESS",
    ".html": "HTML", ".htm": "HTML",
    ".py": "PY", ".rs": "RS", ".go": "GO", ".java": "JAVA",
    ".c": "C", ".cpp": "CPP", ".h": "H",
    ".yaml": "YAML", ".yml": "YAML", ".toml": "TOML",
    ".png": "IMG", ".jpg": "IMG", ".jpeg": "IMG", ".gif": "IMG", ".svg": "SVG", ".webp": "IMG",
    ".txt": "TXT", ".log": "LOG",
    ".vue": "VUE", ".svelte": "SVELTE",
    ".config.js": "CONFIG",
  };
  // 检查双扩展名
  for (const [key, val] of Object.entries(map)) {
    if (filePath.endsWith(key)) return val;
  }
  return ext.slice(1).toUpperCase() || "?";
}

/** 事件类型的中文名 */
function getEventTypeLabel(eventType) {
  const map = {
    "change": "修改",
    "rename": "重命名/移动",
    "add": "新增",
    "unlink": "删除",
    "addDir": "新增目录",
    "unlinkDir": "删除目录",
  };
  return map[eventType] || eventType;
}

/** 获取事件对应的 CSS 颜色类名 */
function getEventColor(eventType) {
  const map = {
    "change": "#f59e0b",
    "rename": "#8b5cf6",
    "add": "#22c55e",
    "unlink": "#ef4444",
    "addDir": "#22c55e",
    "unlinkDir": "#ef4444",
  };
  return map[eventType] || "#6b7280";
}

/** 判断事件来源：用户操作 vs 软件自动，同时提取 agent 名称和软件子类别 */
function getEventSource(filePath) {
  const p = filePath.replace(/\\/g, "/");

  // 提取 agent 名称（如果文件在 agents/xxx/ 目录下）
  let agentName = null;
  const agentMatch = p.match(/\.hanako\/agents\/([^/]+)\//);
  if (agentMatch) agentName = agentMatch[1];

  // 不在 .hanako 内部 → 用户操作
  if (!p.includes("/.hanako/")) {
    return { source: "assistant", agentName, softwareCategory: null };
  }

  // 软件文件细分
  let softwareCategory = "other";

  if (p.includes("/sessions/")) {
    softwareCategory = "session";
  } else if (p.includes("/activity/")) {
    softwareCategory = "activity";
  } else if (p.includes("/desk/")) {
    softwareCategory = "desk";
  } else if (p.includes("/checkpoints/") || p.includes("/.ephemeral/")) {
    softwareCategory = "checkpoint";
  } else if (p.endsWith(".tmp") || p.endsWith(".fingerprint") || p.endsWith(".db-wal") || p.endsWith(".db-shm")) {
    softwareCategory = "temp";
  } else if (p.includes("/logs/") || p.endsWith(".log")) {
    softwareCategory = "log";
  }

  return { source: "software", agentName, softwareCategory };
}

/** 智能截断路径：超过 MAX 段时保留首段 + ... + 最后两段 */
function smartTruncatePath(relPath, maxSegments = 5) {
  const parts = relPath.replace(/\\/g, "/").split("/");
  if (parts.length <= maxSegments) return relPath;
  // 避免单段路径出现 "x/.../x" 的尴尬截断
  if (parts.length <= 2) return relPath;
  return parts[0] + "/.../" + parts.slice(-2).join("/");
}

/** 动态检测 OH-WorkSpace 位置（兼容中英文桌面目录） */
function findOHWorkspace(homeDir) {
  if (!homeDir) return null;
  const candidates = [];
  // 尝试从 XDG user-dirs 读取桌面目录
  try {
    const userDirsPath = path.join(homeDir, ".config", "user-dirs.dirs");
    if (fs.existsSync(userDirsPath)) {
      const content = fs.readFileSync(userDirsPath, "utf8");
      const match = content.match(/XDG_DESKTOP_DIR="\$HOME\/(.+)"/);
      if (match) {
        candidates.push(path.join(homeDir, match[1], "OH-WorkSpace"));
      }
    }
  } catch { /* 权限或解析失败 */ }
  // 常见桌面目录名作为 fallback
  candidates.push(
    path.join(homeDir, "桌面", "OH-WorkSpace"),
    path.join(homeDir, "Desktop", "OH-WorkSpace"),
  );
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

/** 软件子类别的中文标签 */
function getSoftwareCategoryLabel(category) {
  const map = {
    "session": "会话",
    "activity": "活动",
    "desk": "书桌",
    "checkpoint": "检查点",
    "temp": "临时",
    "log": "日志",
    "other": "系统",
  };
  return map[category] || category;
}

// ── 插件主类 ──

export default class FileMonitorPlugin {
  async onload() {
    const { bus, config, log, pluginDir } = this.ctx;

    // 获取当前助手名称（多层 fallback + 从路径动态提取）
    const agentName = this.ctx.agentName
      || this.ctx.agent?.name
      || this.ctx.agent?.id
      || this.ctx.agentId
      || this.ctx.activeAgentId
      || this.ctx.currentAgent
      || process.env.HANA_AGENT_NAME
      || process.env.HANA_AGENT_ID
      || "助手";

    log.info(`agent name resolved: ${agentName}`);

    // 第一时间设置初始 API，防止路由注册时检测不到导致 fallback
    this.ctx._fileMonitorApi = {
      getEvents: () => [],
      getStats: () => ({ total: 0, recent5min: 0, byType: {} }),
      clearEvents: () => 0,
      getWatchers: () => [],
      maxEvents: 0,
      agentName,
    };

    try {

    // 获取配置
    const maxEvents = await config.get("maxEvents") || 200;
    const debounceMs = await config.get("debounceMs") || 200;
    const customIgnores = await config.get("ignoredPatterns") || [];
    const extraPaths = await config.get("watchPaths") || [];

    // ── 路径基准点（提前声明，供后续 computeDisplayPath 使用）──
    const homeDir = process.env.HOME;
    // 动态检测 OH-WorkSpace 位置（兼容不同桌面目录名）
    const ohWorkspace = findOHWorkspace(homeDir);
    const hanaHome = process.env.HANA_HOME
      ? process.env.HANA_HOME
      : (process.env.HOME ? path.join(process.env.HOME, ".hanako") : null);
    let workspaceDir = process.env.HANA_WORKSPACE;

    // 事件环形缓冲区
    const events = [];
    let evtIdCounter = 0;

    // 防抖表: filePath -> { timer, eventType, filePath, id }
    const debounceMap = new Map();
    const MAX_DEBOUNCE = 500; // 防抖表上限，防止内存膨胀

    // 激活的 watcher 列表
    const watchers = [];

    /** 计算用于 UI 展示的路径：相对路径 + 智能截断 */
    function computeDisplayPath(filePath) {
      const normalized = filePath.replace(/\\/g, "/");
      let relPath = normalized;
      let prefix = "";

      // 优先匹配 OH-WorkSpace
      if (ohWorkspace && normalized.startsWith(ohWorkspace + "/")) {
        relPath = normalized.slice(ohWorkspace.length + 1);
        prefix = "OH-WorkSpace/";
      } else if (workspaceDir && normalized.startsWith(workspaceDir + "/")) {
        relPath = normalized.slice(workspaceDir.length + 1);
        prefix = path.basename(workspaceDir) + "/";
      } else if (hanaHome && normalized.startsWith(hanaHome + "/")) {
        relPath = normalized.slice(hanaHome.length + 1);
        prefix = ".hanako/";
      }

      // 智能截断：相对路径段数 > 5 时省略中间
      const display = smartTruncatePath(relPath, 5);
      return {
        relativePath: prefix ? prefix + relPath : relPath,
        displayPath: prefix ? prefix + display : display,
      };
    }

    /** 添加一条事件到缓冲区。preAssignedId 用于防抖时预分配的 ID */
    function pushEvent(eventType, filePath, preAssignedId) {
      // 忽略不应该跟踪的路径
      if (shouldIgnore(filePath, customIgnores)) return;

      const id = (preAssignedId != null) ? preAssignedId : ++evtIdCounter;
      // 如果预分配 ID 大于当前计数器，同步计数器（处理防抖预分配）
      if (preAssignedId != null && preAssignedId > evtIdCounter) {
        evtIdCounter = preAssignedId;
      }
      const sourceInfo = getEventSource(filePath);
      const pathInfo = computeDisplayPath(filePath);
      const evt = {
        id,
        eventType,
        filePath,
        displayPath: pathInfo.displayPath,
        relativePath: pathInfo.relativePath,
        source: sourceInfo.source,
        agentName: sourceInfo.agentName,
        softwareCategory: sourceInfo.softwareCategory,
        softwareCategoryLabel: getSoftwareCategoryLabel(sourceInfo.softwareCategory),
        fileName: path.basename(filePath),
        dirName: path.dirname(filePath),
        ext: path.extname(filePath),
        fileType: getFileTypeLabel(filePath),
        eventLabel: getEventTypeLabel(eventType),
        color: getEventColor(eventType),
        timestamp: new Date().toISOString(),
        timeAgo: Date.now(),
      };
      events.push(evt);
      if (events.length > maxEvents) events.shift();

      // 通过 EventBus 广播给订阅者
      if (bus.emit) {
        bus.emit({ type: "file-monitor:change", payload: evt });
      }

      return evt;
    }

    // ── 重命名检测 ──
    // 缓冲区：暂存最近发生的 unlink 信息，用于与后续 add 配对成 rename
    const _pendingUnlinks = new Map(); // filePath -> { dir, time }
    const RENAME_MATCH_WINDOW = 1200; // unlink 与 add 最大间隔（ms）

    /**
     * 检测 add 事件是否与最近的 unlink 配对（同一目录内的重命名）。
     * 匹配成功时：修改已推送的 unlink 事件为 rename，当前事件也返回 rename。
     */
    function detectAndMergeRename(eventType, filePath) {
      if (eventType === "unlink") {
        _pendingUnlinks.set(filePath, { dir: path.dirname(filePath), time: Date.now() });
        return eventType;
      }

      if (eventType === "add") {
        const now = Date.now();
        const dir = path.dirname(filePath);
        // 遍历 pending unlink，找同一目录内时间匹配的条目
        for (const [upath, uinfo] of _pendingUnlinks) {
          if (uinfo.dir === dir && now - uinfo.time < RENAME_MATCH_WINDOW) {
            _pendingUnlinks.delete(upath);
            // 修改已推送的 unlink 事件为 rename
            for (let i = events.length - 1; i >= 0; i--) {
              if (events[i].eventType === "unlink" && events[i].filePath === upath) {
                events[i].eventType = "rename";
                events[i].eventLabel = getEventTypeLabel("rename");
                events[i].color = getEventColor("rename");
                break;
              }
            }
            return "rename";
          }
        }
        // 清理过期条目
        for (const [upath, uinfo] of _pendingUnlinks) {
          if (now - uinfo.time > RENAME_MATCH_WINDOW + 500) _pendingUnlinks.delete(upath);
        }
        return eventType;
      }

      return eventType;
    }

    /** 防抖合并后推送。预分配 ID 保证事件按到达顺序编号 */
    function debouncedPush(eventType, filePath) {
      const key = `${eventType}:${filePath}`;
      const existing = debounceMap.get(key);

      if (existing) {
        // 同名事件仍在防抖中：重置定时器，复用已分配的 ID
        clearTimeout(existing.timer);
      } else {
        // 新事件：检查防抖表容量
        if (debounceMap.size >= MAX_DEBOUNCE) {
          // 防抖表满了，跳过防抖直接推送
          const finalType = detectAndMergeRename(eventType, filePath);
          pushEvent(finalType, filePath);
          return;
        }
        // 预分配 ID，保证事件按到达顺序编号
        const id = ++evtIdCounter;
        debounceMap.set(key, { timer: null, eventType, filePath, id });
      }

      const entry = debounceMap.get(key);
      const timer = setTimeout(() => {
        debounceMap.delete(key);
        const finalType = detectAndMergeRename(eventType, filePath);
        pushEvent(finalType, filePath, entry.id);
      }, debounceMs);
      entry.timer = timer;
    }

    /** 递归监视一个目录 */
    function watchDirectory(rootPath) {
      if (!fs.existsSync(rootPath)) {
        log.warn(`watch path not found: ${rootPath}`);
        return null;
      }

      if (GLOBAL_WATCHER_COUNT >= MAX_INOTIFY_INSTANCES) {
        log.warn(`inotify instance limit reached (${GLOBAL_WATCHER_COUNT}/${MAX_INOTIFY_INSTANCES}), skipping: ${rootPath}`);
        return null;
      }

      try {
        const watcher = recursiveWatch(rootPath, (eventType, filePath) => {
          debouncedPush(eventType, filePath);
        }, customIgnores, (errPath, err) => {
          if (err.code === "ENOSPC") {
            log.warn(`inotify exhausted (ENOSPC) at ${errPath}, total watchers: ${GLOBAL_WATCHER_COUNT}`);
          } else {
            log.warn(`watch failed for ${errPath}: ${err.message}`);
          }
        });

        watchers.push(watcher);
        log.info(`watching: ${rootPath} (${watcher.getCount()} dirs, global: ${GLOBAL_WATCHER_COUNT}/${MAX_INOTIFY_INSTANCES})`);
        return watcher;
      } catch (err) {
        log.error(`failed to watch ${rootPath}: ${err.message}`);
        return null;
      }
    }

    // ── 注册 EventBus handler：供其他插件/Agent 查询 ──
    if (bus.handle) {
      bus.handle("file-monitor:history", async (payload) => {
        const limit = payload?.limit || 50;
        const since = payload?.since; // 事件 ID，只返回更新的
        const type = payload?.type;   // 按事件类型过滤
        let result = events;
        if (since) result = result.filter(e => e.id > since);
        if (type)  result = result.filter(e => e.eventType === type);
        return result.slice(-limit);
      });

      bus.handle("file-monitor:stats", async () => {
        const stats = { total: events.length };
        const byType = {};
        for (const e of events) {
          byType[e.eventType] = (byType[e.eventType] || 0) + 1;
        }
        stats.byType = byType;
        // 最近 5 分钟的事件数
        const fiveMinAgo = Date.now() - 300000;
        stats.recent5min = events.filter(e => e.timeAgo > fiveMinAgo).length;
        return stats;
      });
    }

    // ── 作为 request 能力注册 ──
    if (bus.registerCapability) {
      bus.registerCapability({
        type: "file-monitor:history",
        title: "File Monitor History",
        description: "Read recent file change events tracked by the file-monitor plugin.",
        permission: "plugin.bus.request",
      });
      bus.registerCapability({
        type: "file-monitor:stats",
        title: "File Monitor Stats",
        description: "Read aggregated statistics about tracked file changes.",
        permission: "plugin.bus.request",
      });
    }

    // ── 确定监控路径 ──
    // 1. 尝试获取 Hanako 的工作目录
    // 2. 用户配置的额外路径

    const watchedPaths = new Set();

    // 可能的 workspace 路径
    // 检测实际的工作目录（取自 HANA_WORKSPACE 环境变量或当前工作目录）
    const cwd = process.cwd();

    // 如果当前工作目录是用户家目录，不把它作为递归监控根路径。
    // 家目录子目录过多，递归添加 fs.watch 会迅速耗尽 inotify 实例（默认 128 个），
    // 导致深层子目录（如 桌面/OH-WorkSpace）无法成功添加 watcher。
    const skipHomeCwd = homeDir && cwd === homeDir;

    const candidatePaths = [
      workspaceDir,
      skipHomeCwd ? null : cwd,
      hanaHome,
      // 显式将用户工作区加入独立监控根路径（动态检测桌面目录）
      ...(ohWorkspace ? [ohWorkspace] : []),
      ...extraPaths,
    ].filter(Boolean);

    // 自动发现 Hanako agent session 目录和书桌目录
    if (hanaHome) {
      const agentsDir = path.join(hanaHome, "agents");
      if (fs.existsSync(agentsDir)) {
        try {
          const agentEntries = fs.readdirSync(agentsDir, { withFileTypes: true });
          for (const agentEntry of agentEntries) {
            if (agentEntry.isDirectory()) {
              // agent session 目录（聊天文件）
              const sessionDir = path.join(agentsDir, agentEntry.name, "sessions");
              if (fs.existsSync(sessionDir)) candidatePaths.push(sessionDir);
              // agent activity 目录
              const activityDir = path.join(agentsDir, agentEntry.name, "activity");
              if (fs.existsSync(activityDir)) candidatePaths.push(activityDir);
              // agent desk（书桌/工作台目录，Hanako 在这里放工作文件）
              const deskDir = path.join(agentsDir, agentEntry.name, "desk");
              if (fs.existsSync(deskDir)) candidatePaths.push(deskDir);
            }
          }
        } catch (_) { /* 权限问题等 */ }
      }
    }

    for (const p of candidatePaths) {
      if (!watchedPaths.has(p)) {
        watchedPaths.add(p);
        watchDirectory(p);
      }
    }

    // 如果没有任何路径被监视，监视插件目录所在的工作区
    if (watchers.length === 0) {
      const fallbackPath = path.dirname(pluginDir);
      watchDirectory(fallbackPath);
    }

    // ── 提供 API 给 routes ──
    // 把事件列表和辅助函数挂到 ctx 上，route 页面可以读取
    this.ctx._fileMonitorApi = {
      getEvents: (limit = 50, since = 0) => {
        let result = events;
        if (since > 0) result = result.filter(e => e.id > since);
        return result.slice(-limit);
      },
      getStats: () => {
        const stats = { total: events.length };
        const byType = {};
        for (const e of events) {
          byType[e.eventType] = (byType[e.eventType] || 0) + 1;
        }
        stats.byType = byType;
        const fiveMinAgo = Date.now() - 300000;
        stats.recent5min = events.filter(e => e.timeAgo > fiveMinAgo).length;
        return stats;
      },
      clearEvents: () => {
        const count = events.length;
        events.length = 0; // 清空数组
        // 取消所有待处理的防抖定时器，避免旧事件"复活"
        for (const entry of debounceMap.values()) {
          clearTimeout(entry.timer);
        }
        debounceMap.clear();
        return count;
      },
      /** 按过滤条件清空：传 filters 时只清除匹配的事件；不传则清空全部 */
      clearFilteredEvents: (filters) => {
        // 无有效过滤条件 → 清空全部
        const hasFilter = filters
          && (filters.types?.length > 0 || filters.sources?.length > 0
            || filters.categories?.length > 0 || filters.agents?.length > 0);
        if (!hasFilter) {
          return this.ctx._fileMonitorApi.clearEvents();
        }
        // 过滤清除
        let cleared = 0;
        for (let i = events.length - 1; i >= 0; i--) {
          const evt = events[i];
          let match = true;
          if (filters.types?.length > 0 && !filters.types.includes(evt.eventType)) match = false;
          if (match && filters.sources?.length > 0 && !filters.sources.includes(evt.source)) match = false;
          if (match && filters.categories?.length > 0 && !filters.categories.includes(evt.softwareCategory)) match = false;
          if (match && filters.agents?.length > 0 && !filters.agents.includes(evt.agentName)) match = false;
          if (match) {
            events.splice(i, 1);
            cleared++;
          }
        }
        return cleared;
      },
      pushEvent,
      getWatchers: () => watchers,
      maxEvents,
      agentName,
    };

    log.info(`File Monitor loaded, watching ${watchers.length} path(s)`);
    } catch (err) {
      log.error(`File Monitor onload failed: ${err.message}`);
      // 确保 routes 至少有 fallback 可用
      this.ctx._fileMonitorApi = this.ctx._fileMonitorApi || {
        getEvents: () => [],
        getStats: () => ({ total: 0, recent5min: 0, byType: {} }),
        clearEvents: () => 0,
        clearFilteredEvents: () => 0,
        getWatchers: () => [],
        maxEvents: 0,
      };
    }
  }

  async onunload() {
    const log = this.ctx?.log;
    const watchers = this.ctx?._fileMonitorApi?.getWatchers?.() || [];
    for (const w of watchers) {
      try { w.close(); } catch {}
    }
    log?.info("File Monitor unloaded, watchers closed");
  }
}

// ── 递归文件监控 ──

/**
 * 手动实现递归目录监听（优化版）
 *
 * 策略：
 * - macOS：使用 fs.watch(dir, { recursive: true }) 单 watcher 覆盖整棵子树。
 * - Linux/其他：按目录贪婪注册 watcher，但强制全局上限 MAX_INOTIFY_INSTANCES，
 *   避免耗尽 max_user_instances（默认 128）。超出上限后仅监视根目录，深层变更
 *   仍可通过根目录的 rename 事件捕获（但无法区分深层文件的 change）。
 *
 * 全局计数器跟踪所有 recursiveWatch 实例共享的活跃 watcher 数量。
 */
let GLOBAL_WATCHER_COUNT = 0;
const MAX_INOTIFY_INSTANCES = 96; // 留 32 给系统 + 其他应用
const MAX_DEPTH = 20;
const IS_MACOS = process.platform === "darwin";

function recursiveWatch(rootPath, onChange, customIgnores = [], onError = null) {
  const watchedDirs = new Map(); // dirPath -> fs.FSWatcher
  const visitedRealPaths = new Set(); // 按真实路径去重，防止 symlink 循环

  /** 获取真实路径用于去重，失败则用原始路径 */
  function resolveRealPath(p) {
    try { return fs.realpathSync(p); } catch { return p; }
  }

  function isIgnored(dirPath) {
    const parts = dirPath.replace(/\\/g, "/").split("/");
    for (const part of parts) {
      if (IGNORE_DIRS.has(part)) return true;
    }
    if (customIgnores.length > 0) {
      for (const pattern of customIgnores) {
        if (pattern.startsWith("*.") && dirPath.endsWith(pattern.slice(1))) return true;
        if (parts.includes(pattern)) return true;
      }
    }
    return false;
  }

  function addWatch(dirPath, depth = 0) {
    if (depth > MAX_DEPTH) return;
    if (isIgnored(dirPath)) return;
    if (!fs.existsSync(dirPath)) return;

    const realPath = resolveRealPath(dirPath);
    if (visitedRealPaths.has(realPath)) return;
    visitedRealPaths.add(realPath);

    if (watchedDirs.has(dirPath)) return;

    // 全局上限保护：超出后只监视根目录（depth 0）
    if (depth > 0 && GLOBAL_WATCHER_COUNT >= MAX_INOTIFY_INSTANCES) {
      return;
    }

    try {
      const watcher = fs.watch(dirPath, { recursive: false }, (eventType, filename) => {
        if (!filename) return;
        const fullPath = path.join(dirPath, filename);

        let resolvedType = eventType;
        if (eventType === "rename") {
          try {
            fs.accessSync(fullPath, fs.constants.F_OK);
            resolvedType = "add";
          } catch {
            resolvedType = "unlink";
          }
        }

        // 新目录延迟添加监听（懒加载）
        if (resolvedType === "add") {
          try {
            if (fs.statSync(fullPath).isDirectory()) {
              setTimeout(() => addWatch(fullPath, depth + 1), 300);
            }
          } catch {}
        }

        // 目录被删除时清理 watcher
        if (resolvedType === "unlink" && watchedDirs.has(fullPath)) {
          try { watchedDirs.get(fullPath).close(); } catch {}
          watchedDirs.delete(fullPath);
          GLOBAL_WATCHER_COUNT = Math.max(0, GLOBAL_WATCHER_COUNT - 1);
        }

        onChange(resolvedType, fullPath);
      });

      watcher.on("error", (err) => {
        // 防御重复 error 事件：已从 watchedDirs 移除则跳过
        if (!watchedDirs.has(dirPath)) return;
        if (onError) onError(dirPath, err);
        try { watcher.close(); } catch {}
        watchedDirs.delete(dirPath);
        GLOBAL_WATCHER_COUNT = Math.max(0, GLOBAL_WATCHER_COUNT - 1);
      });

      watchedDirs.set(dirPath, watcher);
      GLOBAL_WATCHER_COUNT++;

      // 递归子目录（仅在 macOS 下深度递归；Linux 限制深度为 2 以减少实例数）
      const effectiveMaxDepth = IS_MACOS ? MAX_DEPTH : Math.min(2, MAX_DEPTH);
      if (depth < effectiveMaxDepth) {
        try {
          const entries = fs.readdirSync(dirPath, { withFileTypes: true });
          for (const entry of entries) {
            if (entry.isDirectory()) {
              const childPath = path.join(dirPath, entry.name);
              if (!isIgnored(childPath)) {
                addWatch(childPath, depth + 1);
              }
            }
          }
        } catch {}
      }
    } catch (err) {
      if (onError) onError(dirPath, err);
    }
  }

  addWatch(rootPath, 0);

  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      for (const [dir, watcher] of watchedDirs) {
        try { watcher.close(); } catch {}
      }
      GLOBAL_WATCHER_COUNT = Math.max(0, GLOBAL_WATCHER_COUNT - watchedDirs.size);
      watchedDirs.clear();
    },
    getWatchedDirs() {
      return [...watchedDirs.keys()];
    },
    getCount() {
      return watchedDirs.size;
    },
  };
}
