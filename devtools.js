"use strict";

(function () {
  const panels = chrome.devtools.panels;
  const inspectedWindow = chrome.devtools.inspectedWindow;
  const config = STYLES_TO_VSCODE_CONFIG;
  // 只缓存各脚本解析出的路径及读取中的 Promise，不保留大型脚本文本。
  const scriptSourceUrls = new Map();
  let sourceUrlsPromise = null;
  let pageVersion = 0;

  function openInDevTools(resource, lineNumber, columnNumber) {
    // openResource 接收从 0 开始的行号，与点击回调的行号约定不同。
    const line = Number.isInteger(lineNumber) && lineNumber > 0 ? lineNumber - 1 : 0;
    const column = Number.isInteger(columnNumber) && columnNumber > 0 ? columnNumber - 1 : 0;
    panels.openResource(resource.url, line, column);
  }

  // 此函数只读取样式来源元数据，由 inspectedWindow.eval 在被检查页面中执行。
  function collectPageSourceUrls() {
    const urls = new Set();
    function add(value) {
      if (typeof value === "string" && value.trim()) urls.add(value.trim());
    }
    for (const style of document.querySelectorAll("style")) {
      add(style.getAttribute("data-vite-dev-id"));
      const text = style.textContent || "";
      for (const match of text.matchAll(/\/\*[#@]\s*sourceURL=([^\r\n]*?)\s*\*\//g)) add(match[1]);
      const inlineMap = text.match(/\/\*[#@]\s*sourceMappingURL=(data:application\/json[^,\r\n]*,[^\r\n]*?)\s*\*\//);
      if (!inlineMap) continue;
      try {
        const comma = inlineMap[1].indexOf(",");
        const header = inlineMap[1].slice(0, comma);
        const payload = inlineMap[1].slice(comma + 1);
        const json = /;base64/i.test(header)
          ? new TextDecoder().decode(Uint8Array.from(atob(payload), character => character.charCodeAt(0)))
          : decodeURIComponent(payload);
        const map = JSON.parse(json);
        add(map.file);
        for (const source of Array.isArray(map.sources) ? map.sources : []) {
          add(source);
          if (typeof source !== "string" || typeof map.sourceRoot !== "string" || !map.sourceRoot) continue;
          if (/^(?:[a-z]:[\\/]|[a-z][a-z\d+.-]*:\/\/|[\\/])/i.test(source)) continue;
          add(`${map.sourceRoot.replace(/[\\/]+$/, "")}/${source}`);
        }
      } catch (_) {
        // 无法读取的 Source Map 不作为本地路径的识别依据。
      }
    }
    return Array.from(urls);
  }

  /**
   * @description 为 DevTools 异步读取提供超时兜底，允许调用方区分空结果与读取失败。
   * @param {Function} register 接收完成回调并发起读取的函数
   * @param {Array|null} [fallback=[]] 超时、异常或返回值无效时的结果
   * @returns {Promise<Array|null>} 读取结果或失败兜底值
   */
  function readValues(register, fallback = []) {
    return new Promise(resolve => {
      let finished = false;
      const timer = setTimeout(() => finish(fallback), 2000);
      function finish(values) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve(Array.isArray(values) ? values : fallback);
      }
      try {
        register(finish);
      } catch (_) {
        finish(fallback);
      }
    });
  }

  /**
   * @description 读取并缓存当前页面的资源与样式来源，保留资源对象以便按需读取脚本。
   * @returns {Promise<Object>} 当前页资源、源码地址和按需生成的 Webpack 路径缓存
   */
  function getPageSources() {
    if (!sourceUrlsPromise) {
      const resources = readValues(done => inspectedWindow.getResources(done));
      const pageSources = readValues(done => inspectedWindow.eval(
        `(${collectPageSourceUrls.toString()})()`,
        (values, error) => done(error ? [] : values)
      ));
      sourceUrlsPromise = Promise.all([resources, pageSources]).then(([resources, pageUrls]) => {
        const sourceUrls = Array.from(new Set([
          ...resources.map(resource => resource && resource.url), ...pageUrls
        ].filter(value => typeof value === "string")));
        return {
          resources,
          sourceUrls,
          resolver: StylesToVSCode.createResolver({ ...config, sourceUrls })
        };
      });
    }
    return sourceUrlsPromise;
  }

  /**
   * @description 按脚本地址复用读取结果和进行中的请求，失败或内容变化后允许下次点击重新读取。
   * @param {Object} resource DevTools 提供的脚本资源对象
   * @returns {Promise<string[]|null>} 样式模块路径；读取失败或期间缓存失效时返回 null
   */
  async function getScriptSourceUrls(resource) {
    const url = resource.url;
    let sourcesPromise = scriptSourceUrls.get(url);
    if (!sourcesPromise) {
      sourcesPromise = readValues(done => resource.getContent((content, encoding) => {
        // 编码资源无法直接作为 Webpack 文本解析，保留浏览器内打开的兜底。
        done(encoding || typeof content !== "string" ? null :
          StylesToVSCode.collectWebpackSourceUrls(content, config));
      }), null).then(sources => {
        // 较早请求的失败不能删除内容更新后建立的新缓存。
        if (sources === null && scriptSourceUrls.get(url) === sourcesPromise) scriptSourceUrls.delete(url);
        return sources;
      });
      scriptSourceUrls.set(url, sourcesPromise);
    }
    const sources = await sourcesPromise;
    return scriptSourceUrls.get(url) === sourcesPromise ? sources : null;
  }

  /**
   * @description 原有路径无法定位时按需汇总本地脚本的缓存，只读取新增或已失效的脚本。
   * @param {Object} pageSources 当前页面的资源和缓存
   * @returns {Promise<string[]|null>} Webpack 样式模块路径；任一脚本读取失败时返回 null
   */
  function getWebpackSourceUrls(pageSources) {
    if (!pageSources.webpackSourceUrlsPromise) {
      const version = pageVersion;
      pageSources.webpackSourceUrlsPromise = (async () => {
        const urls = new Set();
        for (const resource of pageSources.resources) {
          if (version !== pageVersion) break;
          if (!resource || typeof resource.getContent !== "function" ||
              !StylesToVSCode.isScriptResource(resource.url)) continue;
          const sources = await getScriptSourceUrls(resource);
          // 读取不完整时无法排除其他同名模块，本次不使用部分结果，并允许下次点击重试。
          if (!sources) return null;
          for (const source of sources) urls.add(source);
        }
        return Array.from(urls);
      })().then(sources => {
        if (sources === null) pageSources.webpackSourceUrlsPromise = null;
        return sources;
      });
    }
    return pageSources.webpackSourceUrlsPromise;
  }

  function openInEditor(url, resource, lineNumber, columnNumber) {
    // 由 Chrome 调用 Windows 中注册的 vscode 协议，无需本地服务或额外依赖。
    try {
      chrome.tabs.update(inspectedWindow.tabId, { url }, function () {
        const error = chrome.runtime.lastError;
        if (error) {
          console.warn("Styles to VS Code：打开编辑器失败，已返回 DevTools。", error.message);
          openInDevTools(resource, lineNumber, columnNumber);
        }
      });
    } catch (error) {
      console.warn("Styles to VS Code：打开编辑器失败，已返回 DevTools。", error.message);
      openInDevTools(resource, lineNumber, columnNumber);
    }
  }

  /**
   * @description 资源新增或内容变化时刷新页面元数据，仅使对应脚本缓存失效。
   * @param {Object} resource 新增或发生变化的 DevTools 资源；缺少地址时保守清空脚本缓存
   */
  function invalidateResourceSources(resource) {
    // 同一页面新增资源不能取消正在处理的用户点击。
    sourceUrlsPromise = null;
    if (resource && typeof resource.url === "string") scriptSourceUrls.delete(resource.url);
    else scriptSourceUrls.clear();
  }

  if (inspectedWindow.onResourceAdded) {
    inspectedWindow.onResourceAdded.addListener(invalidateResourceSources);
  }
  if (inspectedWindow.onResourceContentCommitted) {
    inspectedWindow.onResourceContentCommitted.addListener(invalidateResourceSources);
  }
  if (chrome.devtools.network && chrome.devtools.network.onRequestFinished) {
    chrome.devtools.network.onRequestFinished.addListener(request => {
      const url = request && request.request && request.request.url;
      // 同地址脚本重新加载也要刷新；普通图片或接口请求不触发脚本扫描。
      if (StylesToVSCode.isScriptResource(url) || StylesToVSCode.isStyleResource(url, config)) {
        invalidateResourceSources({ url });
      }
    });
  }
  if (chrome.devtools.network && chrome.devtools.network.onNavigated) {
    chrome.devtools.network.onNavigated.addListener(() => {
      pageVersion++;
      sourceUrlsPromise = null;
      scriptSourceUrls.clear();
    });
  }

  panels.setOpenResourceHandler(function (resource, lineNumber, columnNumber) {
    if (!resource || !resource.url) return;
    if (!StylesToVSCode.isStyleResource(resource.url, config)) {
      openInDevTools(resource, lineNumber, columnNumber);
      return;
    }
    const directUrl = StylesToVSCode.createVSCodeUrl(resource.url, lineNumber, columnNumber, config);
    if (directUrl) {
      openInEditor(directUrl, resource, lineNumber, columnNumber);
      return;
    }

    const version = pageVersion;
    return getPageSources().then(async pageSources => {
      if (version !== pageVersion) return;
      let url = pageSources.resolver.createVSCodeUrl(resource.url, lineNumber, columnNumber);
      if (!url) {
        const webpackSourceUrls = await getWebpackSourceUrls(pageSources);
        if (version !== pageVersion) return;
        if (webpackSourceUrls) {
          if (!pageSources.webpackResolver) {
            pageSources.webpackResolver = StylesToVSCode.createResolver({
              ...config,
              sourceUrls: [...pageSources.sourceUrls, ...webpackSourceUrls],
              webpackSourceUrls
            });
          }
          url = pageSources.webpackResolver.createVSCodeUrl(resource.url, lineNumber, columnNumber);
        }
      }
      if (url) openInEditor(url, resource, lineNumber, columnNumber);
      else {
        console.warn("Styles to VS Code：未能从当前页面唯一确定本机路径，已返回 DevTools。", resource.url);
        openInDevTools(resource, lineNumber, columnNumber);
      }
    }).catch(error => {
      if (version === pageVersion) {
        console.warn("Styles to VS Code：读取样式来源失败，已返回 DevTools。", error);
        openInDevTools(resource, lineNumber, columnNumber);
      }
    });
  });
})();
