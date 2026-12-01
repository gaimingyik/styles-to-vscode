"use strict";

(function () {
  const styleFile = /\.(?:vue|css|scss|sass|less|styl|stylus)$/i;

  function normalizePath(value) {
    const parts = [];
    for (const part of value.replace(/\\/g, "/").split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (parts.length <= 1) return null;
        parts.pop();
      } else {
        parts.push(part);
      }
    }
    return parts.join("/");
  }

  function isLocalHost(hostname) {
    if (["localhost", "[::1]", "0.0.0.0"].includes(hostname)) return true;
    if (hostname.endsWith(".localhost")) return true;
    const parts = hostname.split(".").map(Number);
    if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) {
      return false;
    }
    return parts[0] === 127 || parts[0] === 10 ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31);
  }

  function collapseRepeatedSourceDirectory(relative, directory = false) {
    const parts = relative.split("/");
    const directoryLength = directory ? parts.length : parts.length - 1;
    let start = 0;
    let repeated = true;
    // 同时处理 src/views/foo/src/views/foo/ 这样的完整目录前缀重复。
    while (repeated) {
      repeated = false;
      for (let length = 1; start + length * 2 <= directoryLength; length++) {
        const first = parts.slice(start, start + length);
        if (!first.every((part, index) => part.toLowerCase() === parts[start + length + index].toLowerCase())) continue;
        start += length;
        repeated = true;
        break;
      }
    }
    return parts.slice(start).join("/");
  }

  function readSourcePath(resourceUrl) {
    if (typeof resourceUrl !== "string" || !resourceUrl.trim()) return null;
    // 先移除 URL 查询和片段，再解码，保留文件名中经过转义的空格和 #。
    let value = resourceUrl.trim().split(/[?#]/, 1)[0];
    try {
      value = decodeURIComponent(value).replace(/\\/g, "/");
    } catch (_) {
      return null;
    }

    if (/^webpack:\/\//i.test(value)) {
      const match = /^webpack:\/\/([^/]*)(\/.*)$/i.exec(value);
      if (!match) return null;
      value = match[2];
    } else if (/^file:\/\//i.test(value)) {
      try {
        const url = new URL(resourceUrl);
        if (url.hostname && url.hostname !== "localhost") return null;
        value = decodeURIComponent(url.pathname).replace(/\\/g, "/");
        if (!/^\/?[a-z]:\//i.test(value)) return null;
      } catch (_) {
        return null;
      }
    } else if (/^https?:\/\//i.test(value)) {
      let url;
      try {
        url = new URL(resourceUrl);
        if (!isLocalHost(url.hostname)) return null;
        value = decodeURIComponent(url.pathname).replace(/\\/g, "/");
      } catch (_) {
        return null;
      }
    } else if (!/^\/?[a-z]:\//i.test(value) && /^[a-z][a-z\d+.-]*:/i.test(value)) {
      return null;
    }

    value = value.replace(/^\/+/, "").replace(/^(?:\.\/)+/, "").replace(/^@fs\//i, "");
    // 未映射的加载器模块和编译产物继续交给 DevTools，避免误定位。
    if (value.includes("!") || /[<>"|?*\u0000-\u001f]/.test(value)) return null;
    return value;
  }

  function isExcluded(value, config) {
    return config.excludeNodeModules !== false && /(?:^|\/)node_modules(?:\/|$)/i.test(value);
  }

  function normalizeWindowsChunk(value, directory) {
    if (!/^[a-z]:\//i.test(value) || value.slice(2).includes(":")) return null;
    const normalized = normalizePath(value);
    if (!normalized || !/^[a-z]:\//i.test(normalized)) return null;
    const parts = normalized.split("/");
    const srcIndex = parts.findIndex((part, index) => index > 0 && part.toLowerCase() === "src");
    if (srcIndex === -1) return normalized;
    const root = parts.slice(0, srcIndex).join("/");
    const relative = collapseRepeatedSourceDirectory(parts.slice(srcIndex).join("/"), directory);
    return `${root}/${relative}`;
  }

  function resolveAbsolutePath(value) {
    const starts = Array.from(value.matchAll(/(?:^|\/)([a-z]:\/)/gi), match =>
      match.index + match[0].length - match[1].length
    );
    if (!starts.length || starts[0] !== 0) return null;
    const chunks = starts.map((start, index) => {
      const directory = index < starts.length - 1;
      const end = directory ? starts[index + 1] - 1 : value.length;
      return normalizeWindowsChunk(value.slice(start, end), directory);
    });
    if (chunks.some(chunk => !chunk)) return null;
    const file = chunks[chunks.length - 1];
    // 重复的绝对路径前缀必须与最终文件目录一致，避免丢弃冲突的项目路径。
    if (chunks.slice(0, -1).some(directory => !file.toLowerCase().startsWith(`${directory.toLowerCase()}/`))) return null;
    return file;
  }

  function uniquePaths(values) {
    return Array.from(new Map(values.map(value => [value.toLowerCase(), value])).values());
  }

  function encodeSourcePath(value) {
    return value.split("/").map((part, index) =>
      index === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part)
    ).join("/");
  }

  function collectKnownFiles(config) {
    const files = [];
    for (const sourceUrl of Array.isArray(config.sourceUrls) ? config.sourceUrls : []) {
      const value = readSourcePath(sourceUrl);
      if (!value || isExcluded(value, config)) continue;
      const file = resolveAbsolutePath(value);
      if (file) files.push(file);
    }
    return uniquePaths(files);
  }

  function inferSourceRoot(file) {
    const parts = file.split("/");
    const indexes = parts.reduce((result, part, index) => {
      if (index > 0 && index < parts.length - 1 && part.toLowerCase() === "src") result.push(index);
      return result;
    }, []);
    // 嵌套 src 目录无法唯一确定根目录，保留浏览器内打开。
    return indexes.length === 1 ? parts.slice(0, indexes[0]).join("/") : null;
  }

  function isStyleResource(resourceUrl, config = {}) {
    const value = readSourcePath(resourceUrl);
    return Boolean(value && styleFile.test(value) && !isExcluded(value, config));
  }

  /**
   * @description 判断页面资源是否为可读取的本地开发脚本，沿用样式地址的来源限制。
   * @param {string} resourceUrl 页面脚本地址
   * @returns {boolean} 是否可用于补全 Webpack 样式路径
   */
  function isScriptResource(resourceUrl) {
    const value = readSourcePath(resourceUrl);
    return Boolean(value && /\.(?:js|mjs|cjs)$/i.test(value));
  }

  /**
   * @description 从 Webpack 开发脚本的具名模块声明中读取样式路径，仅解析字符串，不执行脚本。
   * @param {string} content 已加载的脚本内容
   * @param {Object} [config={}] 路径过滤配置
   * @returns {string[]} 去重后的样式模块路径，可能为项目相对路径或 Windows 绝对路径
   */
  function collectWebpackSourceUrls(content, config = {}) {
    if (typeof content !== "string") return [];
    const urls = [];
    // Webpack 4、5 的开发产物使用此模块头；只取最后一个 ! 后的源码，排除 loader 路径。
    const modules = /\/\*\*\*\/\s*("(?:\\.|[^"\\\r\n])*")\s*:/g;
    for (const match of content.matchAll(modules)) {
      try {
        const request = JSON.parse(match[1]);
        const value = readSourcePath(request.slice(request.lastIndexOf("!") + 1));
        if (!value || !styleFile.test(value) || isExcluded(value, config)) continue;
        const source = resolveAbsolutePath(value) || normalizePath(value);
        // 后续会按 URL 再次读取路径，需保留文件名中的空格、% 和 # 的转义。
        if (source && source.includes("/")) urls.push(encodeSourcePath(source));
      } catch (_) {
        // 无效的模块字符串不作为文件定位依据。
      }
    }
    return uniquePaths(urls);
  }

  function resolveKnownFile(value, index) {
    const absolute = resolveAbsolutePath(value);
    if (absolute) return absolute;
    if (value.includes(":")) return null;

    let relative = normalizePath(value);
    if (!relative || !relative.includes("/")) return null;
    if (/^src\//i.test(relative)) relative = collapseRepeatedSourceDirectory(relative);
    const lowerRelative = relative.toLowerCase();
    const fileName = lowerRelative.slice(lowerRelative.lastIndexOf("/") + 1);
    const candidates = index.knownFilesByName.get(fileName) || [];
    const matches = candidates.filter(candidate => candidate.lower.endsWith(`/${lowerRelative}`));
    if (matches.length === 1) return matches[0].file;
    if (matches.length > 1 || !index.root || !/^src\//i.test(relative)) return null;
    return resolveAbsolutePath(`${index.root}/${relative}`);
  }

  function createPathIndex(config) {
    const knownFiles = collectKnownFiles(config);
    const roots = uniquePaths(knownFiles.map(inferSourceRoot).filter(Boolean));
    const index = {
      excludeNodeModules: config.excludeNodeModules !== false,
      root: roots.length === 1 ? roots[0] : null,
      knownFilesByName: new Map(),
      webpackFilesByName: new Map()
    };
    for (const file of knownFiles) {
      const lower = file.toLowerCase();
      const fileName = lower.slice(lower.lastIndexOf("/") + 1);
      if (!index.knownFilesByName.has(fileName)) index.knownFilesByName.set(fileName, []);
      index.knownFilesByName.get(fileName).push({ file, lower });
    }

    const sources = Array.isArray(config.webpackSourceUrls) ? config.webpackSourceUrls : [];
    for (const source of uniquePaths(sources.filter(value => typeof value === "string"))) {
      const value = readSourcePath(source);
      if (!value || !styleFile.test(value) || isExcluded(value, index) || !value.includes("/")) continue;
      const fileName = value.slice(value.lastIndexOf("/") + 1).toLowerCase();
      if (!index.webpackFilesByName.has(fileName)) {
        index.webpackFilesByName.set(fileName, { sources: [], file: undefined });
      }
      index.webpackFilesByName.get(fileName).sources.push(value);
    }
    return index;
  }

  function resolveWebpackFile(fileName, index) {
    const group = index.webpackFilesByName.get(fileName);
    if (!group) return null;
    if (group.file !== undefined) return group.file;
    // 同名组只在首次点击时定位一次，避免为未使用的模块提前计算本机路径。
    const files = group.sources.map(value => resolveKnownFile(value, index));
    if (files.some(file => !file)) {
      group.file = null;
    } else {
      const matches = uniquePaths(files);
      group.file = matches.length === 1 ? matches[0] : null;
    }
    return group.file;
  }

  function formatVSCodeUrl(encodedPath, lineNumber, columnNumber) {
    if (!encodedPath) return null;
    // setOpenResourceHandler 提供从 1 开始的行列号；首行在部分版本中为 undefined。
    const line = Number.isInteger(lineNumber) && lineNumber > 0 ? lineNumber : 1;
    const column = Number.isInteger(columnNumber) && columnNumber > 0 ? columnNumber : 1;
    return `vscode://file/${encodedPath}:${line}:${column}`;
  }

  /**
   * @description 为当前页面的数据快照建立文件名索引和路径结果缓存；来源变化时需创建新的解析器。
   * @param {Object} [config={}] 当前页面的 sourceUrls、webpackSourceUrls 和依赖过滤配置
   * @returns {{resolveFile: Function, createVSCodeUrl: Function}} 复用预处理结果的路径与编辑器链接解析方法
   */
  function createResolver(config = {}) {
    const index = createPathIndex(config);
    const results = new Map();

    function getResult(resourceUrl) {
      if (typeof resourceUrl !== "string") return null;
      if (results.has(resourceUrl)) return results.get(resourceUrl);
      const value = readSourcePath(resourceUrl);
      let file = null;
      if (value && styleFile.test(value) && !isExcluded(value, index)) {
        const relative = normalizePath(value);
        file = relative && !relative.includes("/")
          ? resolveWebpackFile(relative.toLowerCase(), index)
          : resolveKnownFile(value, index);
      }
      const result = file ? { file, encodedPath: encodeSourcePath(file) } : null;
      // 缓存定位失败的结果，避免反复遍历同名候选；新数据快照会生成独立缓存。
      results.set(resourceUrl, result);
      return result;
    }

    return Object.freeze({
      /**
       * @description 使用当前来源快照的索引与结果缓存定位本机文件。
       * @param {string} resourceUrl 样式来源地址
       * @returns {string|null} 唯一确定的本机路径，信息不足或有歧义时返回 null
       */
      resolveFile(resourceUrl) {
        const result = getResult(resourceUrl);
        return result ? result.file : null;
      },
      /**
       * @description 复用缓存中的编码路径，每次根据点击位置生成新的编辑器链接。
       * @param {string} resourceUrl 样式来源地址
       * @param {number} [lineNumber] 从 1 开始的行号，缺省使用首行
       * @param {number} [columnNumber] 从 1 开始的列号，缺省使用首列
       * @returns {string|null} 包含本次行列号的编辑器链接，无法定位时返回 null
       */
      createVSCodeUrl(resourceUrl, lineNumber, columnNumber) {
        const result = getResult(resourceUrl);
        return formatVSCodeUrl(result && result.encodedPath, lineNumber, columnNumber);
      }
    });
  }

  /**
   * @description 根据当前页面的源码地址解析本机样式文件，文件名链接需有唯一的 Webpack 模块依据。
   * @param {string} resourceUrl 点击的样式来源地址
   * @param {Object} [config={}] 包含 sourceUrls、webpackSourceUrls 的页面路径上下文和过滤配置
   * @returns {string|null} 本机绝对路径；信息不足或有歧义时返回 null
   */
  function resolveFile(resourceUrl, config = {}) {
    return createResolver(config).resolveFile(resourceUrl);
  }

  /**
   * @description 将唯一确定的本机样式位置转换成 VS Code 协议链接，并保留原始行列号。
   * @param {string} resourceUrl 样式来源地址
   * @param {number} lineNumber 从 1 开始的行号
   * @param {number} columnNumber 从 1 开始的列号
   * @param {Object} [config={}] 当前页面的路径上下文和过滤配置
   * @returns {string|null} 编辑器链接；无法定位时返回 null
   */
  function createVSCodeUrl(resourceUrl, lineNumber, columnNumber, config = {}) {
    return createResolver(config).createVSCodeUrl(resourceUrl, lineNumber, columnNumber);
  }

  globalThis.StylesToVSCode = Object.freeze({
    resolveFile, createVSCodeUrl, isStyleResource, isScriptResource, collectWebpackSourceUrls, createResolver
  });
})();
